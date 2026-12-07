// A shared agent's Home is a folder workspace on its host: until this window holds that row, Files,
// Source Control and every tab keyed by it show nothing, in the teammate's own workspace there and on
// their view of someone else's. The row arrives with the host's folder list, which can fail or come
// before the share is live; this reads it again while such a workspace is active and the row is
// missing, a bounded number of times per link, so a teammate is never left without their Home. A Home
// restored before its share or agent list arrived moves to its live share's host once they do.
import type { AppState } from '@/store/types'
import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  folderWorkspaceKey,
  parseWorkspaceKey
} from '../../../../../shared/workspace/identity/workspace-scope'
import { parsePersonWorkspaceKey } from '../../../../../shared/workspace/identity/person-workspace-key'
import { subscribeToBotChanges } from '@/lib/bot-catalog-snapshot'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import {
  agentHomeHostId,
  agentHomeOwnerHostId,
  sharedBotHostFor,
  subscribeSharedBotHosts
} from './shared-bot-host-catalog'

type HomeCatalogStore = {
  getState: () => Pick<
    AppState,
    | 'activeWorktreeId'
    | 'activeWorkspaceExecutionHostId'
    | 'getKnownWorktreeById'
    | 'fetchProjectGroups'
    | 'fetchFolderWorkspaces'
    | 'folderWorkspaces'
  >
  /** A host-only correction: no activation, so the workspace's picks and local state stay. */
  setState: (update: (state: AppState) => Partial<AppState>) => void
  subscribe: (listener: () => void) => () => void
}

/** Waits between reads while the host answers but the row is still missing; after the last, it
 *  waits for the link to come back or another workspace. Each is spread ±20% so teammates who
 *  reconnect together don't read together. */
export const SHARED_HOME_RETRY_MS = [2_000, 5_000, 15_000, 30_000] as const
const JITTER = 0.2

/** The shared agent's host the active workspace's Home is on: its own Home there, or a view of a
 *  person's workspace in it. */
function sharedHomeHost(state: ReturnType<HomeCatalogStore['getState']>): string | null {
  const id = state.activeWorktreeId
  if (!id) {
    return null
  }
  const person = parsePersonWorkspaceKey(id)
  const rows = selectFolderWorkspaces(state)
  const current = state.activeWorkspaceExecutionHostId
  const hostId = person
    ? agentHomeOwnerHostId(folderWorkspaceKey(person.folderWorkspaceId), {
        rows,
        botId: person.botId
      })
    : (agentHomeHostId(id, { current, rows }) ?? current)
  const parsed = hostId ? parseExecutionHostId(hostId) : null
  if (parsed?.kind !== 'runtime' || (!person && parseWorkspaceKey(id)?.type !== 'folder')) {
    return null
  }
  return sharedBotHostFor({ kind: 'environment', environmentId: parsed.environmentId }) !== null
    ? parsed.environmentId
    : null
}

function linkOf(environmentId: string | null): string | null {
  return environmentId
    ? (sharedBotHostFor({ kind: 'environment', environmentId })?.link ?? null)
    : null
}

/** The live shared host whose list should hold the active Home, while its row is missing. */
function missingSharedHome(state: ReturnType<HomeCatalogStore['getState']>): string | null {
  const environmentId = sharedHomeHost(state)
  if (!environmentId || linkOf(environmentId) !== 'live') {
    return null
  }
  const known = state.getKnownWorktreeById(
    state.activeWorktreeId!,
    state.activeWorkspaceExecutionHostId ?? undefined
  )
  return known?.path ? null : environmentId
}

/** Reads a live shared host's folder list while the active Home's row is missing; returns the stop. */
export function installSharedBotHomeCatalog(
  store: HomeCatalogStore,
  random: () => number = Math.random
): () => void {
  let stopped = false
  let reading = false
  let restartPending = false
  let attempt = 0
  let timer: ReturnType<typeof setTimeout> | null = null
  const clearTimer = (): void => {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
  }
  const read = async (environmentId: string): Promise<void> => {
    reading = true
    restartPending = false
    try {
      const options = { runtimeEnvironmentId: environmentId }
      // Folder rows resolve their owner through their project group, so groups come first.
      await store.getState().fetchProjectGroups(options)
      // A Home that moved to another host while groups were read skips the retired host's folders.
      if (!stopped && missingSharedHome(store.getState()) === environmentId) {
        await store.getState().fetchFolderWorkspaces(options)
      }
    } finally {
      reading = false
    }
    const target = stopped ? null : missingSharedHome(store.getState())
    if (restartPending || target !== environmentId) {
      // A restart (link came back or Home moved) arrived while this read was out: read now.
      restartPending = false
      attempt = 0
      check()
      return
    }
    if (attempt >= SHARED_HOME_RETRY_MS.length) {
      return
    }
    const wait = SHARED_HOME_RETRY_MS[attempt] * (1 + JITTER * (2 * random() - 1))
    attempt += 1
    timer = setTimeout(() => {
      timer = null
      check()
    }, wait)
  }
  // Moves only the active Home's host, if nothing changed it since; the store change starts the reads over.
  const heal = (): void => {
    const { activeWorktreeId: id, activeWorkspaceExecutionHostId: current } = store.getState()
    const live = id
      ? agentHomeHostId(id, {
          current,
          rows: selectFolderWorkspaces(store.getState())
        })
      : null
    if (live) {
      store.setState((state) =>
        state.activeWorktreeId === id && state.activeWorkspaceExecutionHostId === current
          ? { activeWorkspaceExecutionHostId: live }
          : state
      )
    }
  }
  const check = (): void => {
    if (stopped || reading || timer) {
      return
    }
    const environmentId = missingSharedHome(store.getState())
    if (environmentId) {
      void read(environmentId)
    }
  }
  const restart = (): void => {
    attempt = 0
    clearTimer()
    if (reading) {
      restartPending = true
      return
    }
    check()
  }
  // Another workspace starts the reads over; so does its Home's link coming up, while any other
  // change to the shared hosts leaves them be.
  let link = linkOf(sharedHomeHost(store.getState()))
  let watched: readonly unknown[] = []
  const stopStore = store.subscribe(() => {
    const { activeWorktreeId, activeWorkspaceExecutionHostId } = store.getState()
    if (activeWorktreeId !== watched[0] || activeWorkspaceExecutionHostId !== watched[1]) {
      watched = [activeWorktreeId, activeWorkspaceExecutionHostId]
      link = linkOf(sharedHomeHost(store.getState()))
      restart()
    }
  })
  const stopHosts = subscribeSharedBotHosts(() => {
    heal()
    const next = linkOf(sharedHomeHost(store.getState()))
    const cameUp = next === 'live' && link !== 'live'
    link = next
    if (cameUp) {
      restart()
    } else if (next !== 'live') {
      restartPending = false
      clearTimer()
    }
  })
  const stopBots = subscribeToBotChanges(heal)
  heal()
  restart()
  return () => {
    stopped = true
    stopStore()
    stopHosts()
    stopBots()
    clearTimer()
  }
}

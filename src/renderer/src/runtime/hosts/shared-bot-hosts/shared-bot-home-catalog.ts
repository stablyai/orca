// A shared agent's Home is a folder workspace on its host: until this window holds that row, Files,
// Source Control and every tab keyed by it show nothing, in the teammate's own workspace there and on
// their view of someone else's. The row arrives with the host's folder list, which can fail or come
// before the share is live; this reads it again while such a workspace is active and the row is
// missing, a bounded number of times per link, so a teammate is never left without their Home. A Home
// restored before its share or agent list arrived moves to its live share's host once they do.
import type { AppState } from '@/store/types'
import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { parsePersonWorkspaceKey } from '../../../../../shared/workspace/identity/person-workspace-key'
import { subscribeToBotChanges } from '@/lib/bot-catalog-snapshot'
import {
  agentHomeHostId,
  readSharedBotHosts,
  sharedBotHostIdOf,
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
    | 'setActiveWorktree'
  >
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
  const hostId = person
    ? sharedBotHostIdOf(person.botId)
    : (agentHomeHostId(id) ?? state.activeWorkspaceExecutionHostId)
  const parsed = hostId ? parseExecutionHostId(hostId) : null
  if (parsed?.kind !== 'runtime' || (!person && parseWorkspaceKey(id)?.type !== 'folder')) {
    return null
  }
  return readSharedBotHosts().some((view) => view.environmentId === parsed.environmentId)
    ? parsed.environmentId
    : null
}

function linkOf(environmentId: string | null): string | null {
  return readSharedBotHosts().find((view) => view.environmentId === environmentId)?.link ?? null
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
    try {
      const options = { runtimeEnvironmentId: environmentId }
      // Folder rows resolve their owner through their project group, so groups come first.
      await store.getState().fetchProjectGroups(options)
      await store.getState().fetchFolderWorkspaces(options)
    } finally {
      reading = false
    }
    if (
      stopped ||
      attempt >= SHARED_HOME_RETRY_MS.length ||
      missingSharedHome(store.getState()) !== environmentId
    ) {
      return
    }
    const wait = SHARED_HOME_RETRY_MS[attempt] * (1 + JITTER * (2 * random() - 1))
    attempt += 1
    timer = setTimeout(() => {
      timer = null
      check()
    }, wait)
  }
  // Activating again moves the Home to its live host; the store change then starts the reads over.
  const heal = (): void => {
    const { activeWorktreeId, activeWorkspaceExecutionHostId } = store.getState()
    const live = activeWorktreeId ? agentHomeHostId(activeWorktreeId) : null
    if (live && live !== activeWorkspaceExecutionHostId) {
      store.getState().setActiveWorktree(activeWorktreeId, live, { skipActivationSpawn: true })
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

// A shared agent's Home is a folder workspace on its host: until this window holds that row, Files,
// Source Control and every tab keyed by it show nothing. The row arrives with the host's folder list,
// which can fail or come before the share is live; this keeps reading it while the Home is active
// and the row is missing, so a teammate is never left without their Home.
import type { AppState } from '@/store/types'
import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { readSharedBotHosts, subscribeSharedBotHosts } from './shared-bot-host-catalog'

type HomeCatalogStore = {
  getState: () => Pick<
    AppState,
    | 'activeWorktreeId'
    | 'activeWorkspaceExecutionHostId'
    | 'getKnownWorktreeById'
    | 'fetchProjectGroups'
    | 'fetchFolderWorkspaces'
  >
  subscribe: (listener: () => void) => () => void
}

/** Waits between reads while the host answers but the row is still missing; the last repeats. */
export const SHARED_HOME_RETRY_MS = [2_000, 5_000, 15_000, 30_000] as const

/** The shared host whose live link should list the active Home, while the row is missing. */
function missingSharedHome(state: ReturnType<HomeCatalogStore['getState']>): string | null {
  const id = state.activeWorktreeId
  const host = state.activeWorkspaceExecutionHostId
  const parsed = host ? parseExecutionHostId(host) : null
  if (!id || parsed?.kind !== 'runtime' || parseWorkspaceKey(id)?.type !== 'folder') {
    return null
  }
  const shared = readSharedBotHosts().find((view) => view.environmentId === parsed.environmentId)
  if (!shared || shared.link !== 'live') {
    return null
  }
  return state.getKnownWorktreeById(id, host ?? undefined)?.path ? null : shared.environmentId
}

/** Reads a live shared host's folder list while the active Home's row is missing; returns the stop. */
export function installSharedBotHomeCatalog(store: HomeCatalogStore): () => void {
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
    if (missingSharedHome(store.getState()) === environmentId) {
      const wait = SHARED_HOME_RETRY_MS[Math.min(attempt, SHARED_HOME_RETRY_MS.length - 1)]
      attempt += 1
      timer = setTimeout(() => {
        timer = null
        check()
      }, wait)
    }
  }
  const check = (): void => {
    if (reading || timer) {
      return
    }
    const environmentId = missingSharedHome(store.getState())
    if (environmentId) {
      void read(environmentId)
    }
  }
  // Another Home, or a change to the shared hosts (a link that came back), starts the waits over.
  const restart = (): void => {
    attempt = 0
    clearTimer()
    check()
  }
  let watched: readonly unknown[] = []
  const stopStore = store.subscribe(() => {
    const { activeWorktreeId, activeWorkspaceExecutionHostId } = store.getState()
    if (activeWorktreeId !== watched[0] || activeWorkspaceExecutionHostId !== watched[1]) {
      watched = [activeWorktreeId, activeWorkspaceExecutionHostId]
      restart()
    }
  })
  const stopHosts = subscribeSharedBotHosts(restart)
  restart()
  return () => {
    stopStore()
    stopHosts()
    clearTimer()
  }
}

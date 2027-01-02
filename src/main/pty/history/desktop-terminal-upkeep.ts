import { listLiveDaemonPtyIds } from '../../daemon/providers/lifecycle/daemon-provider-state'
import type { Store } from '../../persistence/loading-store/store'

let openCodeGcScheduled = false

export function scheduleTerminalUpkeep(
  store: Store,
  options?: { requireInventory: boolean }
): () => void {
  let stopped = false
  let cancelHistory: (() => void) | undefined
  void import('./terminal-history-gc').then(({ scheduleHistoryGc, cancelHistoryGc }) => {
    if (stopped) {
      return
    }
    cancelHistory = cancelHistoryGc
    scheduleHistoryGc(async () => {
      // Use remembered worktrees so startup never probes protected folders.
      const [{ getKnownWorktreeIdsForHistoryGc }, liveSessionIds] = await Promise.all([
        import('./history-gc-worktree-ids'),
        listLiveDaemonPtyIds().catch(() => null)
      ])
      if (liveSessionIds === null && options?.requireInventory) {
        return null
      }
      return {
        ...getKnownWorktreeIdsForHistoryGc(store),
        liveSessionIds: liveSessionIds && new Set(liveSessionIds)
      }
    })
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  if (!openCodeGcScheduled) {
    openCodeGcScheduled = true
    timer = setTimeout(() => {
      void import('../../opencode/status-hooks/hook-service').then(
        ({ openCodeHookService, openCode2HookService }) => {
          if (stopped) {
            return
          }
          openCodeHookService.configDirGc.schedule(listLiveDaemonPtyIds, 0)
          openCode2HookService.configDirGc.schedule(listLiveDaemonPtyIds, 0)
        }
      )
    }, 3 * 60_000)
    timer.unref()
  }
  return () => {
    stopped = true
    clearTimeout(timer)
    cancelHistory?.()
  }
}

import type { PtyProcessInfo } from '../../../providers/pty/process-info'
import type { WorktreeTerminalStopOptions } from '../../terminal/stop/worktree-terminal-stop-options'
import type { WorktreeSweepPromises, WorktreeSweepTracker } from './forced-sweep-settlement'
import { settleBeforeDeadline } from './settle-before-deadline'
import { sweepProviderByPrefix, sweepRegistryForWorktree } from './worktree-pty-surface-sweeps'
import type { WorktreeTeardownDeps } from './worktree-teardown'

/** The sweeps queue behind each other per PTY, so they must share one deadline. */
export function startWorktreePtySweeps(
  worktreeId: string,
  deps: WorktreeTeardownDeps,
  {
    deadline,
    deadlineError,
    stopPty,
    sweeps,
    inventory
  }: {
    deadline: number
    deadlineError: Error
    stopPty: NonNullable<WorktreeTerminalStopOptions['stopPty']>
    sweeps: WorktreeSweepTracker
    /** Provider sessions already listed; absent makes the provider sweep list within `deadline`. */
    inventory?: PtyProcessInfo[]
  }
): WorktreeSweepPromises {
  // Missing headless/newly-removed graph entries mean zero runtime PTYs; neither sentinel should block removal.
  const runtime = deps.runtime
    ? settleBeforeDeadline(
        sweeps.track(() =>
          deps.runtime!.stopTerminalsForWorktree(worktreeId, {
            list: 'every',
            deadline,
            stopPty,
            ...(deps.resolvedWorktreeId ? { resolvedWorktreeId: deps.resolvedWorktreeId } : {}),
            // A resolved local workspace must not match same-id terminals on other hosts.
            ...(deps.resolvedRuntimeEnvironmentId
              ? { resolvedRuntimeEnvironmentId: deps.resolvedRuntimeEnvironmentId }
              : {
                  resolvedConnectionId:
                    deps.resolvedConnectionId ?? (deps.resolvedWorktreeId ? null : undefined)
                })
          })
        ),
        { stopped: 0 },
        deadline,
        deps.requirePhysicalStop ? deadlineError : undefined,
        (error) =>
          !(
            error instanceof Error &&
            (error.message === 'runtime_unavailable' || error.message === 'selector_not_found')
          )
      )
    : Promise.resolve({ stopped: 0 })
  const provider =
    deps.includeProviderInventory === false
      ? Promise.resolve(0)
      : settleBeforeDeadline(
          sweeps.track(() =>
            sweepProviderByPrefix(
              worktreeId,
              deps.localProvider,
              deadline,
              stopPty,
              deps.onPtyStopped,
              deps.requirePhysicalStop,
              inventory
            )
          ),
          0,
          deadline,
          deps.requirePhysicalStop ? deadlineError : undefined
        )
  const registry =
    deps.includeLocalRegistry === false
      ? Promise.resolve(0)
      : settleBeforeDeadline(
          sweeps.track(() =>
            sweepRegistryForWorktree(
              worktreeId,
              deps.localProvider,
              deadline,
              stopPty,
              deps.onPtyStopped
            )
          ),
          0,
          deadline,
          deps.requirePhysicalStop ? deadlineError : undefined
        )
  // Handle rejections now: sweeps can outlive this call and not every later branch observes all of them.
  for (const sweep of [runtime, provider, registry]) {
    void sweep.catch(() => undefined)
  }
  return { runtime, provider, registry }
}

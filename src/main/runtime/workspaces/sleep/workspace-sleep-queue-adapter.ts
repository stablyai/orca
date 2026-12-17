import { toRuntimeExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { WorkspaceSleepTarget } from '../../../../shared/workspace/lifecycle/workspace-sleep'
import type { LaunchHostRepo } from '../catalog/worktree-launch-host-repo'
import {
  explicitKey,
  observeTerminals,
  queueTerminalWorkspaceCommand,
  runWorkspaceLifecycleCommand,
  workspaceLifecycleKey
} from '../lifecycle/workspace-lifecycle-commands'
import type { WorkspaceLifecycleQueue } from '../lifecycle/workspace-lifecycle-queue'
import type { RemoteWorkspaceCall } from './remote-workspace-terminal-sleep'
import type { WorkspaceSleepAttempt, WorkspaceSleepQueue } from './workspace-sleep-execution'
import type { WorkspaceSleepPlatform } from './workspace-sleep-platform'
import type { LifecycleCommand } from '../lifecycle/workspace-lifecycle-command'

type SleepQueueRuntime = {
  workspaceLifecycle: WorkspaceLifecycleQueue | null
  workspaceSleepPlatform: WorkspaceSleepPlatform | null
  listRepos: () => LaunchHostRepo[]
}

/** Bind each sleep target to its host-scoped lifecycle queue. */
export function createWorkspaceSleepQueue(
  runtime: SleepQueueRuntime,
  environmentCall: (
    platform: WorkspaceSleepPlatform | null,
    environmentId: string
  ) => RemoteWorkspaceCall
): WorkspaceSleepQueue {
  const environmentKey = (environmentId: string, worktreeId: string): string =>
    workspaceLifecycleKey(toRuntimeExecutionHostId(environmentId), worktreeId)
  const lifecycleKey = (target: WorkspaceSleepTarget): string | null => {
    const host = target.terminalHost
    return host.kind === 'environment'
      ? environmentKey(host.environmentId, target.worktreeId)
      : explicitKey(runtime.listRepos(), `id:${target.worktreeId}`)
  }
  return {
    paused: (target) => {
      const key = lifecycleKey(target)
      return key !== null && runtime.workspaceLifecycle?.pausedKeys().includes(key) === true
    },
    blocksHostGone: (target) => {
      const key = lifecycleKey(target)
      const kind = key === null ? undefined : runtime.workspaceLifecycle?.pausedKind(key)
      return kind === 'delete' || kind === 'close'
    },
    submit: (target, command: LifecycleCommand<WorkspaceSleepAttempt>) => {
      const host = target.terminalHost
      const selector = `id:${target.worktreeId}`
      if (host.kind === 'environment') {
        const call = environmentCall(runtime.workspaceSleepPlatform, host.environmentId)
        const key = environmentKey(host.environmentId, target.worktreeId)
        return runWorkspaceLifecycleCommand(runtime.workspaceLifecycle, key, {
          ...command,
          // Any answer from the server, even a refusal, is the server answering.
          observe: async () => {
            try {
              await call('terminal.list', { worktree: selector, limit: 1 }, 15_000)
            } catch (error) {
              if (!(error instanceof Error && 'code' in error)) {
                throw error
              }
            }
          }
        })
      }
      return queueTerminalWorkspaceCommand(runtime, selector, {
        ...command,
        observe: observeTerminals(runtime, selector)
      })
    }
  }
}

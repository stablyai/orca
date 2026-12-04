import type { NestedWorktreeRemovalApproval } from '../../../../shared/worktree/removal/nested-removal'
import type {
  RuntimeWorktreeTerminalCloseResult,
  RuntimeWorktreeTerminalSleepResult
} from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { splitWorktreeId } from '../../../../shared/worktree/id'
import {
  isProvenLivePtyRemovalError,
  isUnstoppedPtyRemovalError
} from '../../../../shared/worktree/removal/removal'
import {
  getExplicitWorktreeIdSelector,
  getRuntimeWorktreeRemovalOptionsKey
} from '../catalog/runtime-worktree-selection'

import type { RemoveManagedWorktreeOptions } from '../catalog/runtime-worktree-selection'
import { hostSleepKey } from '../../terminal/stop/worktree-terminal-sleep-key'
import {
  resolveWorktreeHostRouting,
  type LaunchHostRepo
} from '../catalog/worktree-launch-host-repo'
import type {
  LifecycleCommand,
  LifecycleDeleteOptions,
  LifecycleOutcome
} from './workspace-lifecycle-command'
import type { ResolvedRuntimeWorktreeRemovalTarget } from '../removal/runtime-worktree-removal-target'
import type { WorkspaceLifecycleQueue } from './workspace-lifecycle-queue'

type RemovalFlag = 'force' | 'runHooks' | 'allowUnverifiedPtyStop' | 'allowFailedArchiveHook'

export function workspaceLifecycleKey(hostId: ExecutionHostId, worktreeId: string): string {
  return hostSleepKey(hostId, worktreeId)
}

type LifecycleRuntime = {
  readonly workspaceLifecycle: WorkspaceLifecycleQueue | null
  listRepos: () => readonly LaunchHostRepo[]
  showManagedWorktree: (
    selector: string
  ) => Promise<{ id: string; repoId: string; hostId?: string | null }>
}

type ObservingRuntime = {
  listTerminals: (
    selector: string,
    limit: number,
    opts: { requireFreshPtyLiveness?: boolean }
  ) => Promise<unknown>
}

export function runWorkspaceLifecycleCommand<T>(
  queue: WorkspaceLifecycleQueue | null,
  key: string,
  command: LifecycleCommand<T>
): Promise<T> {
  return queue ? queue.submit(key, command) : command.run()
}

const LIVENESS_UNAVAILABLE = 'terminal_liveness_unavailable'

export function terminalLostContact(error: unknown): boolean {
  return error instanceof Error && error.message === LIVENESS_UNAVAILABLE
}

// The host could not say whether the stops took; a terminal observed still live is definite.
export function sleepOutcome(result: RuntimeWorktreeTerminalSleepResult): LifecycleOutcome {
  return result.postStopVerified === false && result.postStopFailure === LIVENESS_UNAVAILABLE
    ? 'unverifiable'
    : 'settled'
}

export function closeOutcome(result: RuntimeWorktreeTerminalCloseResult): LifecycleOutcome {
  return result.ptyStopVerdict === 'unverifiable' ? 'unverifiable' : 'settled'
}

/** A delete whose PTY stop went unproven (not seen live) lost contact; any other error is definite. */
export function deleteLostContact(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false
  }
  return (
    error.message === LIVENESS_UNAVAILABLE ||
    (isUnstoppedPtyRemovalError(error.message) && !isProvenLivePtyRemovalError(error.message))
  )
}

export function observeTerminals(runtime: ObservingRuntime, selector: string) {
  return async (): Promise<void> => {
    try {
      await runtime.listTerminals(selector, 1, { requireFreshPtyLiveness: true })
    } catch (error) {
      // Any other answer (the workspace is gone, say) is the host answering.
      if (terminalLostContact(error)) {
        throw error
      }
    }
  }
}

export function explicitKey(
  repos: readonly LaunchHostRepo[],
  selector: string,
  hostId?: string | null
): string | null {
  const worktreeId = getExplicitWorktreeIdSelector(selector)
  const repoId = worktreeId ? splitWorktreeId(worktreeId)?.repoId : undefined
  if (!worktreeId || !repoId) {
    return null
  }
  const named = parseExecutionHostId(hostId ?? undefined)?.id
  if (named) {
    return workspaceLifecycleKey(named, worktreeId)
  }
  const routing = resolveWorktreeHostRouting(repos, { repoId })
  if (routing.kind === 'ambiguous') {
    return null
  }
  return workspaceLifecycleKey(
    routing.kind === 'resolved' ? routing.hostId : LOCAL_EXECUTION_HOST_ID,
    worktreeId
  )
}

async function lookedUpKey(
  runtime: LifecycleRuntime,
  selector: string,
  hostId?: string
): Promise<string> {
  const worktree = await runtime.showManagedWorktree(selector)
  const named = parseExecutionHostId(hostId ?? worktree.hostId ?? undefined)?.id
  if (named) {
    return workspaceLifecycleKey(named, worktree.id)
  }
  const routing = resolveWorktreeHostRouting(runtime.listRepos(), worktree)
  if (routing.kind === 'ambiguous') {
    throw new Error('worktree_execution_host_unresolved')
  }
  return workspaceLifecycleKey(
    routing.kind === 'resolved' ? routing.hostId : LOCAL_EXECUTION_HOST_ID,
    worktree.id
  )
}

export function queueTerminalWorkspaceCommand<T>(
  runtime: LifecycleRuntime,
  selector: string,
  command: LifecycleCommand<T>
): Promise<T> {
  const queue = runtime.workspaceLifecycle
  if (!queue) {
    return command.run()
  }
  const key = explicitKey(runtime.listRepos(), selector)
  return key
    ? queue.submit(key, command)
    : queue.submitResolving(() => lookedUpKey(runtime, selector), command)
}

export function queueWorkspaceDelete<T>(
  runtime: Pick<LifecycleRuntime, 'workspaceLifecycle'> & ObservingRuntime,
  selector: string,
  hostId: ExecutionHostId | undefined,
  requested: Partial<Record<RemovalFlag, boolean>> &
    Pick<RemoveManagedWorktreeOptions, 'deleteBranch'> & {
      approvedNestedWorktrees?: readonly NestedWorktreeRemovalApproval[]
    },
  resolve: () => Promise<ResolvedRuntimeWorktreeRemovalTarget>,
  run: (
    target: ResolvedRuntimeWorktreeRemovalTarget,
    options: RemoveManagedWorktreeOptions
  ) => Promise<T>
): Promise<T> {
  const removal = {
    ...(requested.deleteBranch !== undefined ? { deleteBranch: requested.deleteBranch } : {}),
    force: requested.force === true,
    runHooks: requested.runHooks === true,
    allowUnverifiedPtyStop: requested.allowUnverifiedPtyStop === true,
    allowFailedArchiveHook: requested.allowFailedArchiveHook === true
  }
  let target: ResolvedRuntimeWorktreeRemovalTarget | undefined
  const resolveTarget = async () => (target ??= await resolve())
  const options: LifecycleDeleteOptions = {
    // A reviewed nested delete must not share a plain delete's reply, which refuses the nesting.
    key: `${getRuntimeWorktreeRemovalOptionsKey(removal)}${requested.approvedNestedWorktrees ? `:nested:${JSON.stringify(requested.approvedNestedWorktrees)}` : ''}`,
    force: removal.allowUnverifiedPtyStop,
    label: getExplicitWorktreeIdSelector(selector) ?? selector
  }
  const command: LifecycleCommand<T> = {
    kind: 'delete',
    run: async () => {
      const resolved = await resolveTarget()
      return run(resolved, { ...removal, hostId: resolved.hostId })
    },
    lostContact: deleteLostContact,
    observe: () => observeTerminals(runtime, target ? `id:${target.id}` : selector)(),
    delete: options
  }
  const queue = runtime.workspaceLifecycle
  if (!queue) {
    return command.run()
  }
  // A pinned id already has the same queue key as its canonical spelling. Reserve it before Git reads.
  const key = hostId ? explicitKey([], selector, hostId) : null
  return key
    ? queue.submit(key, command)
    : queue.submitResolving(async () => {
        const resolved = await resolveTarget()
        return workspaceLifecycleKey(resolved.hostId ?? LOCAL_EXECUTION_HOST_ID, resolved.id)
      }, command)
}

/** Archive deletes the checkout, so it queues as a delete; its own key refuses to join a plain delete. */
export function queueWorkspaceArchive<T>(
  runtime: LifecycleRuntime & ObservingRuntime,
  selector: string,
  hostId: string | undefined,
  run: () => Promise<T>
): Promise<T> {
  return submitCheckoutDelete(runtime, selector, hostId, {
    kind: 'delete',
    run,
    lostContact: deleteLostContact,
    observe: observeTerminals(runtime, selector),
    delete: {
      key: 'archive',
      force: false,
      label: getExplicitWorktreeIdSelector(selector) ?? selector
    }
  })
}

function submitCheckoutDelete<T>(
  runtime: LifecycleRuntime,
  selector: string,
  hostId: string | undefined,
  command: LifecycleCommand<T>
): Promise<T> {
  const queue = runtime.workspaceLifecycle
  if (!queue) {
    return command.run()
  }
  const key = explicitKey(runtime.listRepos(), selector, hostId)
  return key
    ? queue.submit(key, command)
    : queue.submitResolving(
        () =>
          lookedUpKey(runtime, selector, hostId).catch((error: unknown) => {
            // A delete legitimately reaches a workspace Git no longer lists; nothing orders it.
            if (error instanceof Error && error.message === 'selector_not_found') {
              return null
            }
            throw error
          }),
        command
      )
}

/** Restore is ordered with this workspace's other commands; one sent during its archive is refused. */
export function queueWorkspaceRestore<T>(
  runtime: LifecycleRuntime,
  selector: string,
  hostId: string | undefined,
  run: () => Promise<T>
): Promise<T> {
  // Restore takes a bare worktree id too; key it the same way so it never skips the queue.
  const worktreeId = getExplicitWorktreeIdSelector(selector) ?? selector
  const key = explicitKey(runtime.listRepos(), `id:${worktreeId}`, hostId)
  return key
    ? runWorkspaceLifecycleCommand(runtime.workspaceLifecycle, key, { kind: 'wake', run })
    : run()
}

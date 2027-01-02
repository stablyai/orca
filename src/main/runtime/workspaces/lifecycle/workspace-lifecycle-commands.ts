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
  readStructuredSessionTeardownRefusal,
  StructuredSessionTeardownRefusedError
} from '../../../../shared/worktree/removal/structured-session-teardown-refusal'
import { RecipeWorkspaceRemovalError } from '../../../../shared/remote-runtime/ephemeral-vm-recipes/recipe-host-removal'
import { LiveChildWorkerRemovalRefusalError } from '../removal/live-child-worker-refusal'
import {
  getExplicitWorktreeIdSelector,
  getRuntimeWorktreeRemovalOptionsKey,
  worktreeRemovalTargetHost,
  type RemoveManagedWorktreeOptions,
  type RuntimeWorktreeRemovalTarget
} from '../catalog/runtime-worktree-selection'
import { hostSleepKey, listSleepWorkspaceId } from '../../terminal/stop/worktree-terminal-sleep-key'
import type { PtyList } from '../../terminal/records/runtime-terminal-state-records'
import {
  resolveWorktreeHostRouting,
  type LaunchHostRepo
} from '../catalog/worktree-launch-host-repo'
import type {
  LifecycleCommand,
  LifecycleDeleteOptions,
  LifecycleOutcome
} from './workspace-lifecycle-command'
import type { RuntimeWorkspaces } from '../runtime-workspaces-contract'
import type { WorkspaceLifecycleQueue } from './workspace-lifecycle-queue'

type RemovalFlag =
  | 'force'
  | 'autoArchive'
  | 'runHooks'
  | 'allowUnverifiedPtyStop'
  | 'allowFailedArchiveHook'
  | 'requireMissingCheckout'
  | 'keepCompanionChanges'
  | 'keepUncommittedChanges'

export function workspaceLifecycleKey(hostId: ExecutionHostId, worktreeId: string): string {
  return hostSleepKey(hostId, worktreeId)
}

type QueueRuntime = { parts: { workspaces: Pick<RuntimeWorkspaces, 'workspaceLifecycle'> } }

/** Which repo and host a workspace belongs to, for the queue its commands wait in. */
export type LifecycleKeyLookups = {
  listRepos: () => readonly LaunchHostRepo[]
  showManagedWorktree: (
    selector: string
  ) => Promise<{ id: string; repoId: string; hostId?: string | null }>
}

type LifecycleRuntime = QueueRuntime & { parts: { catalog: LifecycleKeyLookups } }

export type ObservingRuntime = {
  parts: {
    queries: {
      listTerminals: (
        selector: string,
        limit: number,
        opts: { requireFreshPtyLiveness?: boolean }
      ) => Promise<unknown>
    }
  }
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
  // The session gate answered; path text quoting a PTY marker is not lost contact.
  if (isProvenSessionRefusal(error)) {
    return false
  }
  if (!(error instanceof Error)) {
    return false
  }
  return (
    error.message === LIVENESS_UNAVAILABLE ||
    (isUnstoppedPtyRemovalError(error.message) && !isProvenLivePtyRemovalError(error.message))
  )
}

/** The gate's own error, or the recipe relay's copy of the environment's reply carrying the same proof. */
function isProvenSessionRefusal(error: unknown): boolean {
  return (
    error instanceof LiveChildWorkerRemovalRefusalError ||
    error instanceof StructuredSessionTeardownRefusedError ||
    (error instanceof RecipeWorkspaceRemovalError &&
      readStructuredSessionTeardownRefusal(error.data) !== null)
  )
}

export function observeTerminals(runtime: ObservingRuntime, selector: string) {
  return async (): Promise<void> => {
    try {
      await runtime.parts.queries.listTerminals(selector, 1, { requireFreshPtyLiveness: true })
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
  hostId?: string | null,
  list?: PtyList
): string | null {
  const worktreeId = getExplicitWorktreeIdSelector(selector)
  const repoId = worktreeId ? splitWorktreeId(worktreeId)?.repoId : undefined
  if (!worktreeId || !repoId) {
    return null
  }
  const named = parseExecutionHostId(hostId ?? undefined)?.id
  if (named) {
    return workspaceLifecycleKey(named, listSleepWorkspaceId(worktreeId, list))
  }
  const routing = resolveWorktreeHostRouting(repos, { repoId })
  if (routing.kind === 'ambiguous') {
    return null
  }
  return workspaceLifecycleKey(
    routing.kind === 'resolved' ? routing.hostId : LOCAL_EXECUTION_HOST_ID,
    listSleepWorkspaceId(worktreeId, list)
  )
}

async function lookedUpKey(
  runtime: LifecycleRuntime,
  selector: string,
  hostId?: string,
  list?: PtyList
): Promise<string> {
  const worktree = await runtime.parts.catalog.showManagedWorktree(selector)
  const listWorkspaceId = listSleepWorkspaceId(worktree.id, list)
  const named = parseExecutionHostId(hostId ?? worktree.hostId ?? undefined)?.id
  if (named) {
    return workspaceLifecycleKey(named, listWorkspaceId)
  }
  const routing = resolveWorktreeHostRouting(runtime.parts.catalog.listRepos(), worktree)
  if (routing.kind === 'ambiguous') {
    throw new Error('worktree_execution_host_unresolved')
  }
  return workspaceLifecycleKey(
    routing.kind === 'resolved' ? routing.hostId : LOCAL_EXECUTION_HOST_ID,
    listWorkspaceId
  )
}

/** `list`: whose terminals the command takes; a teammate's own list queues apart from the host's. */
export function queueTerminalWorkspaceCommand<T>(
  runtime: LifecycleRuntime,
  selector: string,
  command: LifecycleCommand<T>,
  list: PtyList = 'host'
): Promise<T> {
  const queue = runtime.parts.workspaces.workspaceLifecycle
  if (!queue) {
    return command.run()
  }
  const key = explicitKey(runtime.parts.catalog.listRepos(), selector, undefined, list)
  return key
    ? queue.submit(key, command)
    : queue.submitResolving(() => lookedUpKey(runtime, selector, undefined, list), command)
}

function submitResolvedCheckoutDelete<T>(
  runtime: QueueRuntime & ObservingRuntime,
  selector: string,
  hostId: string | undefined,
  options: LifecycleDeleteOptions,
  resolve: () => Promise<RuntimeWorktreeRemovalTarget>,
  run: (
    target: RuntimeWorktreeRemovalTarget,
    selectedHost: ExecutionHostId | undefined
  ) => Promise<T>
): Promise<T> {
  const parsedHostId = parseExecutionHostId(hostId)?.id
  let target: RuntimeWorktreeRemovalTarget | undefined
  let pendingResolve: Promise<RuntimeWorktreeRemovalTarget> | undefined
  const resolveTarget = (): Promise<RuntimeWorktreeRemovalTarget> => {
    if (!pendingResolve) {
      pendingResolve = resolve().then((resolved) => {
        target = resolved
        return resolved
      })
    }
    return pendingResolve
  }
  const command: LifecycleCommand<T> = {
    kind: 'delete',
    run: async () => {
      const resolved = await resolveTarget()
      return run(resolved, worktreeRemovalTargetHost(resolved, parsedHostId))
    },
    lostContact: deleteLostContact,
    observe: () => observeTerminals(runtime, target ? `id:${target.id}` : selector)(),
    delete: options
  }
  const queue = runtime.parts.workspaces.workspaceLifecycle
  if (!queue) {
    return command.run()
  }
  // A pinned id already has the same queue key as its canonical spelling. Reserve it before Git reads.
  const key = parsedHostId ? explicitKey([], selector, parsedHostId) : null
  if (key) {
    // Capture checkout identity on arrival so an external replacement during a queue wait is refused.
    resolveTarget().catch(() => {})
    return queue.submit(key, command)
  }
  return queue.submitResolving(async () => {
    const resolved = await resolveTarget()
    return workspaceLifecycleKey(
      worktreeRemovalTargetHost(resolved, parsedHostId) ?? LOCAL_EXECUTION_HOST_ID,
      resolved.id
    )
  }, command)
}

export function queueWorkspaceDelete<T>(
  runtime: QueueRuntime & ObservingRuntime,
  selector: string,
  hostId: string | undefined,
  requested: Partial<Record<RemovalFlag, boolean>> &
    Pick<RemoveManagedWorktreeOptions, 'deleteBranch'> & {
      approvedNestedWorktrees?: readonly NestedWorktreeRemovalApproval[]
      replyBeforeCallerStop?: boolean
      approvedArchiveHash?: string
      shownCheckoutId?: string | null
      worktreeInstanceId?: string
    },
  resolve: () => Promise<RuntimeWorktreeRemovalTarget>,
  run: (
    target: RuntimeWorktreeRemovalTarget,
    removal: Record<RemovalFlag, boolean> &
      Pick<
        RemoveManagedWorktreeOptions,
        'hostId' | 'deleteBranch' | 'approvedArchiveHash' | 'shownCheckoutId'
      >
  ) => Promise<T>
): Promise<T> {
  const removal = {
    ...(requested.deleteBranch !== undefined ? { deleteBranch: requested.deleteBranch } : {}),
    approvedArchiveHash: requested.approvedArchiveHash,
    shownCheckoutId: requested.shownCheckoutId,
    force: requested.force === true,
    autoArchive: requested.autoArchive === true,
    runHooks: requested.runHooks === true,
    allowUnverifiedPtyStop: requested.allowUnverifiedPtyStop === true,
    allowFailedArchiveHook: requested.allowFailedArchiveHook === true,
    requireMissingCheckout: requested.requireMissingCheckout === true,
    keepCompanionChanges: requested.keepCompanionChanges === true,
    keepUncommittedChanges: requested.keepUncommittedChanges === true
  }
  const plan = requested.approvedNestedWorktrees
  // A nested delete checks its reviewed plan instead of the shown id.
  const keyed = plan ? { ...removal, shownCheckoutId: undefined } : removal
  const options: LifecycleDeleteOptions = {
    // A reviewed nested delete must not share a plain delete's reply, which refuses the nesting.
    // Nor may a delete meant for another workspace at this path.
    // A caller-first delete owns its own early-reply callback and must never coalesce with another.
    key: requested.replyBeforeCallerStop
      ? null
      : `${getRuntimeWorktreeRemovalOptionsKey(keyed)}${plan ? `:nested:${JSON.stringify(plan)}` : ''}${requested.worktreeInstanceId ? `:instance:${requested.worktreeInstanceId}` : ''}`,
    force: removal.allowUnverifiedPtyStop,
    label: getExplicitWorktreeIdSelector(selector) ?? selector
  }
  return submitResolvedCheckoutDelete(runtime, selector, hostId, options, resolve, (target, host) =>
    run(target, { ...removal, ...(host ? { hostId: host } : {}) })
  )
}

/** Archive deletes the checkout, so it queues as a delete; its own key refuses to join a plain delete. */
export function queueWorkspaceArchive<T>(
  runtime: QueueRuntime & ObservingRuntime,
  selector: string,
  hostId: string | undefined,
  resolve: () => Promise<RuntimeWorktreeRemovalTarget>,
  run: (
    target: RuntimeWorktreeRemovalTarget,
    selectedHost: ExecutionHostId | undefined
  ) => Promise<T>
): Promise<T> {
  return submitResolvedCheckoutDelete(
    runtime,
    selector,
    hostId,
    {
      key: 'archive',
      force: false,
      label: getExplicitWorktreeIdSelector(selector) ?? selector
    },
    resolve,
    run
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
  const key = explicitKey(runtime.parts.catalog.listRepos(), `id:${worktreeId}`, hostId)
  return key
    ? runWorkspaceLifecycleCommand(runtime.parts.workspaces.workspaceLifecycle, key, {
        kind: 'wake',
        run
      })
    : run()
}

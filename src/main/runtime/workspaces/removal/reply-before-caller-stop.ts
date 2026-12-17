import type { RemoveWorktreeResult } from '../../../../shared/worktree/create-types'

/** Long enough for the reply to land and the CLI to print it and exit before its terminal stops. */
export const CALLER_STOP_GRACE_MS = 1_500

/** What a removal already knows when it reaches the stop, so the early reply can still show it. */
export type CallerStopAcceptedFields = Pick<
  RemoveWorktreeResult,
  'archiveHookOverride' | 'archiveHookSkipped'
> & { warning?: string }

/** Fields, or a read of them that runs only when a caller is waiting for the early reply. */
export type CallerStopAccepted =
  | CallerStopAcceptedFields
  | (() => Promise<CallerStopAcceptedFields>)

/** Called by every removal path right before it stops the workspace's terminals and sessions. */
export type BeforeCallerStop = (accepted?: CallerStopAcceptedFields) => Promise<void>

/** One removal's PTY stop: target, PTY-stop waiver, and what an early reply would report. */
export type RemovalPtyStop = (
  worktreeId?: string,
  allow?: boolean,
  accepted?: CallerStopAccepted
) => Promise<void>

/** Options forwarding beforeCallerStop and optional caller identity into removal handlers. */
export function callerStopRemovalOptions(
  beforeCallerStop: BeforeCallerStop | undefined,
  params: { callerTerminalHandle?: string; callerSessionAddress?: string }
): {
  beforeCallerStop?: BeforeCallerStop
  callerTerminalHandle?: string
  callerSessionAddress?: string
} {
  if (!beforeCallerStop) {
    return {}
  }
  return {
    beforeCallerStop,
    ...(params.callerTerminalHandle ? { callerTerminalHandle: params.callerTerminalHandle } : {}),
    ...(params.callerSessionAddress ? { callerSessionAddress: params.callerSessionAddress } : {})
  }
}

/** The hook a PTY stop runs, with this stop's accepted fields resolved only if a caller waits. */
export function bindCallerStop(
  beforeCallerStop: BeforeCallerStop | undefined,
  accepted: CallerStopAccepted | undefined
): (() => Promise<void>) | undefined {
  return (
    beforeCallerStop &&
    (async () => beforeCallerStop(typeof accepted === 'function' ? await accepted() : accepted))
  )
}

export type CallerStopRemovalOutcome<T> =
  | { kind: 'finished'; result: T }
  | { kind: 'accepted'; fields: CallerStopAcceptedFields }

/**
 * Removal stops every terminal and agent session in the workspace before deleting it. When the
 * caller runs in one of them, that stop kills it before the reply arrives (#47665). The pre-stop
 * refusals (archive hook, dirty checkout, unique id, live child worker, cleanup's idle veto) run
 * first, so reaching the stop means the removal was accepted: answer then, give the reply a moment
 * to land, and let the stop and delete continue. Refusals after that point (an unproven stop
 * without --force, Git's own delete) reach only the log. The caller is stopped before the delete,
 * so a shell cwd cannot pin the checkout on Windows.
 */
export async function replyBeforeCallerStop<T>(
  run: (beforeCallerStop: BeforeCallerStop) => Promise<T>,
  options: {
    graceMs?: number
    onLateFailure: (error: unknown) => void
    onLateResult?: (result: T) => void
  }
): Promise<CallerStopRemovalOutcome<T>> {
  const graceMs = options.graceMs ?? CALLER_STOP_GRACE_MS
  let accept!: (fields: CallerStopAcceptedFields) => void
  const accepted = new Promise<{ kind: 'accepted'; fields: CallerStopAcceptedFields }>(
    (resolve) => {
      accept = (fields) => resolve({ kind: 'accepted', fields })
    }
  )
  let reachedStop = false
  const beforeCallerStop: BeforeCallerStop = async (fields) => {
    // A path may stop terminals more than once; only the first stop waits for the reply.
    if (reachedStop) {
      return
    }
    reachedStop = true
    accept(fields ?? {})
    await new Promise<void>((resolve) => setTimeout(resolve, graceMs))
  }
  const work = run(beforeCallerStop).then((result) => ({ kind: 'finished' as const, result }))
  const outcome = await Promise.race([work, accepted])
  if (outcome.kind === 'accepted') {
    // The caller already has its answer; nobody is left to read a later failure but the log.
    work.then(({ result }) => options.onLateResult?.(result), options.onLateFailure)
  }
  return outcome
}

/** Runs `remove` as before, or answers its caller first when the caller runs inside the target. */
export function removeAnsweringCallerFirst<T extends object>(
  params: { replyBeforeCallerStop?: boolean },
  label: string,
  remove: (beforeCallerStop?: BeforeCallerStop) => Promise<T>
): Promise<CallerStopRemovalOutcome<T>> {
  if (!params.replyBeforeCallerStop) {
    return remove().then((result) => ({ kind: 'finished', result }))
  }
  return replyBeforeCallerStop(remove, {
    onLateFailure: (error) =>
      console.warn(`[workspace-removal] ${label} failed after answering its caller:`, error),
    // Git can keep the workspace without throwing, e.g. when a checkout reappeared at its path.
    onLateResult: (result) => {
      if ('replacementCheckoutAtPath' in result && result.replacementCheckoutAtPath === true) {
        console.warn(`[workspace-removal] ${label} was kept after answering its caller`, result)
      }
    }
  })
}

/** Recipe destroys and nested deletes stop terminals before all their own refusals have run. */
export function assertCanAnswerCallerFirst(params: {
  replyBeforeCallerStop?: boolean
  destroyHost?: true
  approvedNestedWorktrees?: readonly unknown[]
}): void {
  if (params.replyBeforeCallerStop && (params.destroyHost || params.approvedNestedWorktrees)) {
    throw new Error('Run this removal from another workspace: it cannot answer its caller first.')
  }
}

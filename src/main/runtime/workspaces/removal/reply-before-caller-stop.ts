/** Long enough for the reply to land and the CLI to print it and exit before its terminal stops. */
export const CALLER_STOP_GRACE_MS = 1_500

export type CallerStopRemovalOutcome<T> = { kind: 'finished'; result: T } | { kind: 'accepted' }

/**
 * Removal stops every terminal and agent session in the workspace before deleting it. When the
 * caller runs in one of them, that stop kills it before the reply arrives (#47665). Every refusal
 * (archive hook, dirty checkout, unique id, live child worker) runs before the stop, so reaching it
 * means the removal was accepted: answer then, give the reply a moment to land, and let the stop
 * and delete continue. The caller is stopped before the delete, so a shell cwd cannot pin the
 * checkout on Windows, and the `--force` waiver still governs the stop.
 */
export async function replyBeforeCallerStop<T>(
  run: (beforePtyStop: () => Promise<void>) => Promise<T>,
  options: { graceMs?: number; onLateFailure: (error: unknown) => void }
): Promise<CallerStopRemovalOutcome<T>> {
  const graceMs = options.graceMs ?? CALLER_STOP_GRACE_MS
  let accept!: () => void
  const accepted = new Promise<{ kind: 'accepted' }>((resolve) => {
    accept = () => resolve({ kind: 'accepted' })
  })
  let reachedStop = false
  const beforePtyStop = async (): Promise<void> => {
    // A path may stop terminals more than once; only the first stop waits for the reply.
    if (reachedStop) {
      return
    }
    reachedStop = true
    accept()
    await new Promise<void>((resolve) => setTimeout(resolve, graceMs))
  }
  const work = run(beforePtyStop).then((result) => ({ kind: 'finished' as const, result }))
  const outcome = await Promise.race([work, accepted])
  if (outcome.kind === 'accepted') {
    // The caller already has its answer; nobody is left to read a later failure but the log.
    work.catch(options.onLateFailure)
  }
  return outcome
}

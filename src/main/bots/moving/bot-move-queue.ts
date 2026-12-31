// One step at a time per move, and long steps (packing, installing) that a caller asks about again
// instead of holding a call open.
const queues = new Map<string, Promise<unknown>>()

export function inBotMoveQueue<T>(moveId: string, work: () => Promise<T>): Promise<T> {
  const run = (queues.get(moveId) ?? Promise.resolve()).then(work, work)
  const settled = run.catch(() => undefined)
  queues.set(moveId, settled)
  void settled.then(() => {
    if (queues.get(moveId) === settled) {
      queues.delete(moveId)
    }
  })
  return run
}

type LongStep = { done: Promise<void>; outcome?: { value: unknown } | { error: unknown } }
const longSteps = new Map<string, LongStep>()
const LONG_STEP_WAIT_MS = 10_000

/** Starts the step, or asks after the one under way; null while it still runs. Its outcome is
 *  handed out once, so asking again after a failure starts it again. */
export async function longBotMoveStep<T>(
  moveId: string,
  kind: string,
  work: () => Promise<T>,
  waitMs = LONG_STEP_WAIT_MS
): Promise<T | null> {
  const key = `${moveId}:${kind}`
  let step = longSteps.get(key)
  if (!step) {
    const started: LongStep = {
      done: inBotMoveQueue(moveId, work).then(
        (value) => {
          started.outcome = { value }
        },
        (error: unknown) => {
          started.outcome = { error }
        }
      )
    }
    step = started
    longSteps.set(key, step)
  }
  let timer: NodeJS.Timeout | undefined
  await Promise.race([
    step.done,
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, waitMs)
    })
  ])
  clearTimeout(timer)
  const { outcome } = step
  if (!outcome) {
    return null
  }
  if (longSteps.get(key) === step) {
    longSteps.delete(key)
  }
  if ('error' in outcome) {
    throw outcome.error
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: `kind` names one step, whose every call passes the same work.
  return outcome.value as T
}

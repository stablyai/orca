import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'

/** Bound caller wait, not the completion of an already submitted filesystem operation.
 * Callers retain ownership until the actual work settles. */
export async function withRexDeadline<T>(
  deadline: number,
  operation: (signal: AbortSignal) => Promise<T>
): Promise<T> {
  const controller = new AbortController()
  const error = new Error('Rex operation deadline elapsed')
  const remaining = deadline - Date.now()
  if (remaining <= 0) {
    throw error
  }
  const timer = setTimeout(() => controller.abort(error), remaining)
  try {
    const result = await waitForPromiseWithSignal(operation(controller.signal), controller.signal)
    if (Date.now() >= deadline) {
      throw error
    }
    return result
  } finally {
    clearTimeout(timer)
    controller.abort(error)
  }
}

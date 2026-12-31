import type { RuntimeAgentPromptWriteOptions } from './agent-prompt-write-options'
export function assertAgentPromptRequestActive(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new Error('request_aborted')
  }
}

export async function waitForAgentPromptPromise<T>(
  promise: Promise<T>,
  signal?: AbortSignal,
  timeoutMs?: number
): Promise<T> {
  if (!signal && timeoutMs === undefined) {
    return await promise
  }
  assertAgentPromptRequestActive(signal)
  return await new Promise<T>((resolve, reject) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const finish = (result: { value: T } | { error: unknown }): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      if ('error' in result) {
        reject(result.error)
      } else {
        resolve(result.value)
      }
    }
    const onAbort = (): void => finish({ error: new Error('request_aborted') })
    signal?.addEventListener('abort', onAbort, { once: true })
    if (signal?.aborted) {
      onAbort()
      return
    }
    if (timeoutMs !== undefined) {
      timer = setTimeout(() => finish({ error: new Error('timeout') }), timeoutMs)
    }
    promise.then(
      (value) => finish({ value }),
      (error: unknown) => finish({ error })
    )
  })
}

export async function waitForAgentPromptDelay(
  delayMs: number,
  signal?: AbortSignal
): Promise<void> {
  if (!signal) {
    await new Promise((resolve) => setTimeout(resolve, delayMs))
    return
  }
  assertAgentPromptRequestActive(signal)
  await new Promise<void>((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(new Error('request_aborted'))
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, delayMs)
    signal.addEventListener('abort', onAbort, { once: true })
    if (signal.aborted) {
      onAbort()
    }
  })
}

export function agentPromptObservationSignal(
  options: RuntimeAgentPromptWriteOptions
): AbortSignal | undefined {
  return options.signal && options.observationSignal
    ? AbortSignal.any([options.signal, options.observationSignal])
    : (options.signal ?? options.observationSignal)
}

export function createAgentPromptSignals(
  observationSignal: AbortSignal | undefined,
  callerSignal: AbortSignal | undefined,
  lifecycleSignal: AbortSignal
): {
  deliverySignal: AbortSignal
  admissionSignal: AbortSignal
} {
  const deliverySignal = callerSignal
    ? AbortSignal.any([callerSignal, lifecycleSignal])
    : lifecycleSignal
  const admissionSignal = observationSignal
    ? AbortSignal.any([observationSignal, deliverySignal])
    : deliverySignal
  return { deliverySignal, admissionSignal }
}

export const LAUNCH_COMPOSER_WAIT_MS = 8_000

/** Claude loses an Enter sent before its composer is up (#34580). Returns the paste's signal: a caller
 *  that disconnects during the hold must not withdraw its prompt. A watch still unready at 8 s refuses. */
export async function holdForLaunchComposer(
  launchWatch: Promise<boolean> | undefined,
  signals: ReturnType<typeof createAgentPromptSignals>,
  assertGeneration: () => void
): Promise<AbortSignal> {
  if (!launchWatch) {
    return signals.admissionSignal
  }
  try {
    if (
      !(await waitForAgentPromptPromise(
        launchWatch,
        signals.deliverySignal,
        LAUNCH_COMPOSER_WAIT_MS
      ))
    ) {
      throw new Error('terminal_guard_not_writable')
    }
  } catch (error) {
    assertGeneration()
    throw error instanceof Error && error.message === 'timeout'
      ? new Error('terminal_guard_not_writable')
      : error
  }
  return signals.deliverySignal
}

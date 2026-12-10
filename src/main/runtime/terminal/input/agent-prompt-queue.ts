export const TERMINAL_PROMPT_QUEUED_CANCELLED = 'terminal_prompt_queued_cancelled'

/** Serializes a terminal's prompt writes. A caller that gives up while waiting for its turn is
 *  abandoned before any write, so its prompt never lands after it stopped waiting (#57417). */
export async function serializeAgentPromptQueue<T>(
  tails: Map<string, Promise<void>>,
  ptyId: string,
  generation: number,
  submit: () => Promise<T>,
  wait?: { signal?: AbortSignal }
): Promise<T> {
  const queueKey = `${ptyId}\u0000${generation}`
  const waitedBehind = tails.has(queueKey)
  const previous = tails.get(queueKey) ?? Promise.resolve()
  let abandoned = false
  const queuedSince = Date.now()
  let waitedMs: number | undefined
  const captureQueueWait = () => {
    // First capture wins: a legitimate 0ms wait is a measurement, not an unset value.
    waitedMs ??= Date.now() - queuedSince
  }
  const submission = previous
    .catch(() => undefined)
    .then(() => {
      // The queue metric ends when the write starts, so the caller's own paste/Enter time stays out.
      captureQueueWait()
      if (wait?.signal?.aborted) {
        abandoned = true
        throw new Error(TERMINAL_PROMPT_QUEUED_CANCELLED)
      }
      if (abandoned) {
        throw new Error(TERMINAL_PROMPT_QUEUED_CANCELLED)
      }
      return submit()
    })
  const tail = submission.then(
    () => undefined,
    () => undefined
  )
  tails.set(queueKey, tail)
  void tail.then(() => {
    if (tails.get(queueKey) === tail) {
      tails.delete(queueKey)
    }
  })
  try {
    if (waitedBehind && wait?.signal) {
      return await awaitAgentPromptQueueTurn(previous, wait.signal, () => {
        abandoned = true
        captureQueueWait()
      }).then(() => submission)
    }
    return await submission
  } finally {
    if (waitedBehind) {
      // Nothing else records that a send waited behind another (#57417).
      console.info(
        `[terminal] an agent prompt waited ${waitedMs}ms behind another on ${ptyId}${abandoned ? ' and was cancelled by its caller before writing' : ''}`
      )
    }
  }
}

/** Cancels only the wait for the terminal's queue turn: a submission already writing keeps its own abort handling. */
async function awaitAgentPromptQueueTurn(
  previous: Promise<void>,
  signal: AbortSignal,
  abandon: () => void
): Promise<void> {
  if (signal.aborted) {
    abandon()
    throw new Error(TERMINAL_PROMPT_QUEUED_CANCELLED)
  }
  await new Promise<void>((resolve, reject) => {
    const settled = () => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }
    const onAbort = () => {
      abandon()
      reject(new Error(TERMINAL_PROMPT_QUEUED_CANCELLED))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    previous.then(settled, settled)
  })
}

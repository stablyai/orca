export type NativeChatPtySubmissionOutcome = 'not-submitted' | 'uncertain' | 'submitted'
// Per-PTY serialization for native-chat clear+body+Enter sequences.
// Why: Enter is delayed (busy-agent safety). Without a queue, a second send's
// clear/body can interleave with the first Enter window and still glue or race
// the agent composer. Each sequence owns the line until its Enter fires.
//
// Option commands (model switch) cancel/await this queue first so a delayed chat
// Enter cannot land on Claude's model confirmation dialog.

export type NativeChatPtySendQueueHandle = {
  /** `keepInput` skips the unsubmitted-input clear, e.g. while a dialog owns the agent's input. */
  cancel: (keepInput?: boolean) => void
  settleAfterMs: number
  settled: Promise<void>
  outcome: Promise<NativeChatPtySubmissionOutcome>
  bodyStarted: () => boolean
  finished: () => boolean
}

export type EnqueueNativeChatPtySendOptions = {
  /** Clear leftover TUI input only if cancellation follows start but precedes submission. */
  onCancelUnsubmitted?: (beforeClear: () => void) => void
  canStartOrdered?: () => boolean
}

type PtyQueueState = {
  tail: Promise<void>
  orderedTail?: Promise<string | undefined>
  freeAt: number
  depth: number
  handles: Set<NativeChatPtySendQueueHandle>
}

const ptyQueues = new Map<string, PtyQueueState>()

function getOrCreateState(ptyId: string): PtyQueueState {
  let state = ptyQueues.get(ptyId)
  if (!state) {
    state = { tail: Promise.resolve(), freeAt: Date.now(), depth: 0, handles: new Set() }
    ptyQueues.set(ptyId, state)
  }
  return state
}

export function cancelNativeChatPtySends(ptyId: string): void {
  const state = ptyQueues.get(ptyId)
  if (!state) {
    return
  }
  for (const handle of state.handles) {
    handle.cancel()
  }
}

export async function waitForNativeChatPtyIdle(ptyId: string): Promise<void> {
  const state = ptyQueues.get(ptyId)
  if (!state) {
    return
  }
  await state.tail
}

/** Wait for earlier sends; start synchronously when idle to avoid deferring the body write. */
export function enqueueNativeChatPtySend(
  ptyId: string,
  durationMs: number,
  start: (ctx: {
    isCancelled: () => boolean
    beforeSend: () => void
    after?: string
    delay: (ms: number, fn: () => void) => void
    markWriteStarted: () => void
    /** Input belongs to the next prompt as soon as Enter can have landed. */
    markSubmitDispatched: (id?: string) => void
    markSubmitted: (outcome?: NativeChatPtySubmissionOutcome) => void
  }) => void,
  options?: EnqueueNativeChatPtySendOptions
): NativeChatPtySendQueueHandle {
  const now = Date.now()
  const state = getOrCreateState(ptyId)
  const waitMs = Math.max(0, state.freeAt - now)
  const settleAfterMs = waitMs + Math.max(0, durationMs)
  state.freeAt = Math.max(now, state.freeAt) + Math.max(0, durationMs)
  state.depth += 1

  const previous = state.tail
  const ordered = options?.canStartOrdered ? Promise.withResolvers<string | undefined>() : undefined
  let cancelled = false
  let preserveInput = false
  let bodyStarted = false
  let finished = false
  let submitDispatched = false
  let writeStarted = false
  let result: NativeChatPtySubmissionOutcome | undefined
  let resolveOutcome!: (result: NativeChatPtySubmissionOutcome) => void
  const outcome = new Promise<NativeChatPtySubmissionOutcome>((resolve) => {
    resolveOutcome = resolve
  })
  const timers: ReturnType<typeof setTimeout>[] = []
  let release: (() => void) | null = null

  const finishEntry = (): void => {
    if (finished) {
      return
    }
    finished = true
    const resolve = release
    release = null
    resolve?.()
  }

  const delay = (ms: number, fn: () => void): void => {
    const timer = setTimeout(() => {
      if (!cancelled) {
        fn()
      }
    }, ms)
    timers.push(timer)
  }

  const markSubmitted = (value: NativeChatPtySubmissionOutcome = 'submitted'): void => {
    result = value
    finishEntry()
  }

  const execute = (after?: string): Promise<void> =>
    new Promise<void>((resolve) => {
      release = resolve
      if (cancelled) {
        release = null
        finished = true
        resolve()
        return
      }
      bodyStarted = true
      start({
        isCancelled: () => cancelled,
        beforeSend: () => {
          if (cancelled) {
            throw new Error('Chat send cancelled')
          }
        },
        after,
        delay,
        markSubmitted,
        markSubmitDispatched: (id) => {
          submitDispatched = true
          if (id) {
            ordered?.resolve(id)
          }
        },
        markWriteStarted: () => {
          writeStarted = true
        }
      })
      if (durationMs <= 0) {
        markSubmitted()
      }
    })

  const afterReceipt = (): Promise<void> => previous.then(() => execute())
  const runPromise =
    state.depth === 1 && waitMs === 0
      ? execute()
      : ordered && state.orderedTail
        ? state.orderedTail.then((id) =>
            id && !cancelled && options?.canStartOrdered?.() ? execute(id) : afterReceipt()
          )
        : afterReceipt()

  const dropHandle = (): void => {
    state.handles.delete(handle)
  }

  const settleQueueEntry = (): void => {
    state.depth = Math.max(0, state.depth - 1)
    finished = true
    resolveOutcome(result ?? (writeStarted ? 'uncertain' : 'not-submitted'))
    dropHandle()
    // Release idle PTY keys so closed panes cannot accumulate permanent queue entries.
    if (state.depth === 0 && state.handles.size === 0 && ptyQueues.get(ptyId) === state) {
      ptyQueues.delete(ptyId)
    }
  }

  const settled = runPromise.then(settleQueueEntry, settleQueueEntry)
  // Only writes carrying the host's dependency may start before the preceding Enter receipt.
  state.tail = ordered
    ? Promise.all([previous, settled]).then(() => ordered.resolve(undefined))
    : settled
  state.orderedTail = ordered?.promise

  const handle: NativeChatPtySendQueueHandle = {
    cancel: (keepInput = false) => {
      preserveInput ||= keepInput
      if (cancelled || finished) {
        return
      }
      cancelled = true
      for (const timer of timers) {
        clearTimeout(timer)
      }
      if (!submitDispatched) {
        result = 'not-submitted'
      }
      const shouldClear = writeStarted && !submitDispatched
      // Refund only this sequence’s window; later queued Enters still hold the line and their cards.
      state.freeAt = Math.max(Date.now(), state.freeAt - Math.max(0, durationMs))
      finishEntry()
      dropHandle()
      if (shouldClear && !keepInput) {
        options?.onCancelUnsubmitted?.(() => {
          if (preserveInput || submitDispatched) {
            throw new Error('Chat input no longer belongs to this send')
          }
        })
      }
    },
    settleAfterMs,
    settled,
    outcome,
    bodyStarted: () => bodyStarted,
    finished: () => finished
  }
  state.handles.add(handle)
  return handle
}

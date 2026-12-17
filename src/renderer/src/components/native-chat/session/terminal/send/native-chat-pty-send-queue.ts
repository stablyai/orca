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
}

export type NativeChatPtySendContext = {
  signal: AbortSignal
  beforeSend: () => void
  after?: OrderedSubmit
  trackWrite: <T>(write: Promise<T>) => Promise<T>
  delay: (ms: number, fn: () => void) => void
  markInputAccepted: () => void
  /** Input belongs to the next prompt as soon as Enter can have landed. */
  markSubmitDispatched: (submit?: OrderedSubmit) => void
  markSubmitted: (outcome?: NativeChatPtySubmissionOutcome) => void
}

type OrderedSubmit = { id: string; runtimeId: string }

export type EnqueueNativeChatPtySendOptions = {
  /** Clear leftover TUI input only if cancellation follows accepted input but precedes submission. */
  onCancelUnsubmitted?: (beforeClear: () => void) => void | Promise<void>
  ordered?: boolean
}

type PtyQueueState = {
  tail: Promise<void>
  orderedTail?: Promise<OrderedSubmit | undefined>
  freeAt: number
  handles: Set<NativeChatPtySendQueueHandle>
}

const ptyQueues = new Map<string, PtyQueueState>()

function getOrCreateState(ptyId: string): PtyQueueState {
  let state = ptyQueues.get(ptyId)
  if (!state) {
    state = { tail: Promise.resolve(), freeAt: Date.now(), handles: new Set() }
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
  start: (ctx: NativeChatPtySendContext) => void,
  options?: EnqueueNativeChatPtySendOptions
): NativeChatPtySendQueueHandle {
  const now = Date.now()
  const state = getOrCreateState(ptyId)
  const waitMs = Math.max(0, state.freeAt - now)
  const settleAfterMs = waitMs + Math.max(0, durationMs)
  state.freeAt = Math.max(now, state.freeAt) + Math.max(0, durationMs)

  const previous = state.tail
  const ordered = options?.ordered ? Promise.withResolvers<OrderedSubmit | undefined>() : undefined
  const controller = new AbortController()
  const { signal } = controller
  let preserveInput = false
  let finished = false
  let submitDispatched = false
  let inputAccepted = false
  const outcome = Promise.withResolvers<NativeChatPtySubmissionOutcome>()
  const writes: Promise<unknown>[] = []
  const timers: ReturnType<typeof setTimeout>[] = []

  const delay = (ms: number, fn: () => void): void => {
    const timer = setTimeout(() => {
      if (!signal.aborted) {
        fn()
      }
    }, ms)
    timers.push(timer)
  }

  const markSubmitted = (value: NativeChatPtySubmissionOutcome = 'submitted'): void => {
    finished = true
    outcome.resolve(value)
  }

  const execute = async (after?: OrderedSubmit): Promise<NativeChatPtySubmissionOutcome> => {
    if (!signal.aborted) {
      start({
        signal,
        beforeSend: () => signal.throwIfAborted(),
        after,
        trackWrite: (write) => {
          writes.push(write)
          return write
        },
        delay,
        markSubmitted,
        markSubmitDispatched: (submit) => {
          submitDispatched = true
          if (submit) {
            ordered?.resolve(submit)
          }
        },
        markInputAccepted: () => {
          inputAccepted = true
        }
      })
    }
    return outcome.promise
  }

  const afterReceipt = () => previous.then(() => execute())
  const runPromise =
    !state.handles.size && waitMs === 0
      ? execute()
      : ordered && state.orderedTail
        ? state.orderedTail.then((submit) =>
            submit && !signal.aborted ? execute(submit) : afterReceipt()
          )
        : afterReceipt()

  const settleQueueEntry = async (): Promise<void> => {
    // Cancellation can stop timers, but already admitted writes still own the PTY.
    if (writes.length) {
      await Promise.allSettled(writes)
    }
    if (signal.aborted && inputAccepted && !submitDispatched && !preserveInput) {
      await options?.onCancelUnsubmitted?.(() => {
        if (preserveInput) {
          throw new Error('Chat input no longer belongs to this send')
        }
      })
    }
    state.handles.delete(handle)
    // Release idle PTY keys so closed panes cannot accumulate permanent queue entries.
    if (state.handles.size === 0) {
      ptyQueues.delete(ptyId)
    }
  }

  const receipt = runPromise
    .catch((): NativeChatPtySubmissionOutcome => (inputAccepted ? 'uncertain' : 'not-submitted'))
    .finally(settleQueueEntry)
  const settled = receipt.then(() => undefined)
  // Only writes carrying the host's dependency may start before the preceding Enter receipt.
  state.tail = ordered
    ? Promise.all([previous, settled]).then(() => ordered.resolve(undefined))
    : settled
  state.orderedTail = ordered?.promise

  const handle: NativeChatPtySendQueueHandle = {
    cancel: (keepInput = false) => {
      preserveInput ||= keepInput
      if (signal.aborted || finished) {
        return
      }
      controller.abort()
      for (const timer of timers) {
        clearTimeout(timer)
      }
      if (submitDispatched) {
        return
      }
      // Refund only this sequence’s window; later queued Enters still hold the line and their cards.
      state.freeAt = Math.max(Date.now(), state.freeAt - Math.max(0, durationMs))
      markSubmitted('not-submitted')
    },
    settleAfterMs,
    settled,
    outcome: receipt
  }
  state.handles.add(handle)
  return handle
}

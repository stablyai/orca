export type NativeChatPtySubmissionOutcome = 'not-submitted' | 'uncertain' | 'submitted'
// Per-PTY serialization for native-chat clear+body+Enter sequences.
// Why: Enter is delayed (busy-agent safety). Without a queue, a second send's
// clear/body can interleave with the first Enter window and still glue or race
// the agent composer. Each sequence owns the line until its Enter fires.
//
// Option commands (model switch) cancel/await this queue first so a delayed chat
// Enter cannot land on Claude's model confirmation dialog; cancelled sends report
// 'not-submitted' through `onPreempted` so their messages show as not sent.

type NativeChatPtySendQueueHandle = {
  /** `keepInput` skips the unsubmitted-input clear, e.g. while a dialog owns the agent's input. */
  cancel: (keepInput?: boolean) => void
  settleAfterMs: number
  settled: Promise<void>
  outcome: Promise<NativeChatPtySubmissionOutcome>
  bodyStarted: () => boolean
  /** Enter left for the agent, though its acknowledgment may still be out. */
  enterSent: () => boolean
  finished: () => boolean
}

type EnqueueNativeChatPtySendOptions = {
  /** Clear leftover TUI input only if cancellation follows start but precedes submission. */
  onCancelUnsubmitted?: () => void
  /** Another sequence cancelled this one before it submitted; the outcome is 'not-submitted'. */
  onPreempted?: () => void
  /** Cancelled after its write started but before the agent acknowledged it: the outcome is 'uncertain'. */
  onPreemptedUncertain?: () => void
}

type PtyQueueState = {
  tail: Promise<void>
  freeAt: number
  depth: number
  /** Each queued handle with its preempt, the cancel issued by anyone other than its sender. */
  handles: Map<NativeChatPtySendQueueHandle, () => void>
}

const ptyQueues = new Map<string, PtyQueueState>()

function getOrCreateState(ptyId: string): PtyQueueState {
  let state = ptyQueues.get(ptyId)
  if (!state) {
    state = { tail: Promise.resolve(), freeAt: Date.now(), depth: 0, handles: new Map() }
    ptyQueues.set(ptyId, state)
  }
  return state
}

export function cancelNativeChatPtySends(ptyId: string): void {
  const state = ptyQueues.get(ptyId)
  if (!state) {
    return
  }
  for (const preempt of state.handles.values()) {
    preempt()
  }
}

/** Resolves once earlier sends settle; true when one of them may have reached the agent. */
export async function waitForNativeChatPtyIdle(ptyId: string): Promise<boolean> {
  const state = ptyQueues.get(ptyId)
  if (!state) {
    return false
  }
  const ahead = [...state.handles.keys()]
  await state.tail
  const outcomes = await Promise.all(ahead.map((handle) => handle.outcome))
  return outcomes.some((outcome) => outcome !== 'not-submitted')
}

/** Wait for earlier sends; start synchronously when idle to avoid deferring the body write. */
export function enqueueNativeChatPtySend(
  ptyId: string,
  durationMs: number,
  start: (ctx: {
    isCancelled: () => boolean
    /** Cancelled by a dialog that took the agent's input, not by Stop, a model change or an unmount. */
    cutOffByDialog: () => boolean
    delay: (ms: number, fn: () => void) => void
    /** Call when Enter (or the terminal write that completes the send) fires. */
    markWriteStarted: () => void
    markEnterSent: () => void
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

  let cancelled = false
  let cutOffByDialog = false
  let bodyStarted = false
  let finished = false
  let submitted = false
  let writeStarted = false
  let enterSent = false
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
    submitted = true
    finishEntry()
  }

  const execute = (): Promise<void> =>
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
        cutOffByDialog: () => cutOffByDialog,
        delay,
        markSubmitted,
        markWriteStarted: () => {
          writeStarted = true
        },
        markEnterSent: () => {
          enterSent = true
        }
      })
      if (durationMs <= 0) {
        markSubmitted()
      }
    })

  const runPromise =
    state.depth === 1 && waitMs === 0 ? execute() : state.tail.then(() => execute())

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
  state.tail = settled

  const cancel = (keepInput = false): void => {
    if (cancelled) {
      return
    }
    cancelled = true
    cutOffByDialog = keepInput
    for (const timer of timers) {
      clearTimeout(timer)
    }
    const shouldClear = bodyStarted && !submitted
    // Refund only this sequence’s window; later queued Enters still hold the line and their cards.
    state.freeAt = Math.max(Date.now(), state.freeAt - Math.max(0, durationMs))
    finishEntry()
    dropHandle()
    if (shouldClear && !keepInput) {
      options?.onCancelUnsubmitted?.()
    }
  }

  const preempt = (): void => {
    if (cancelled || submitted) {
      return
    }
    // A started write may already have reached the agent, so it must not read as unsent.
    const uncertain = writeStarted
    result = uncertain ? 'uncertain' : 'not-submitted'
    cancel()
    if (uncertain) {
      options?.onPreemptedUncertain?.()
    } else {
      options?.onPreempted?.()
    }
  }

  const handle: NativeChatPtySendQueueHandle = {
    cancel,
    settleAfterMs,
    settled,
    outcome,
    bodyStarted: () => bodyStarted,
    enterSent: () => enterSent || result === 'submitted',
    finished: () => finished
  }
  state.handles.set(handle, preempt)
  return handle
}

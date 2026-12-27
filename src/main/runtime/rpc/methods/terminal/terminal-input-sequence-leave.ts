import { waitForPromiseWithSignal } from '../../../../../shared/concurrency/abort-signal-reason'
import { MOBILE_SOFT_LEAVE_GRACE_MS } from '../../../terminal/layout/mobile-terminal-presence-timing'

export type TerminalInputSequenceLeave = {
  drained: Promise<void>
  timer?: ReturnType<typeof setTimeout>
}

type DrainableSequence = {
  tail: Promise<void>
  strict?: { pending: number; blocked: boolean }
  closing?: TerminalInputSequenceLeave
}

export function resumeTerminalInputSequence(session: DrainableSequence | undefined): void {
  if (session) {
    clearTimeout(session.closing?.timer)
    session.closing = undefined
  }
}

export function finishTerminalInputSequenceLeave(
  session: DrainableSequence | undefined,
  drained: Promise<void> | undefined
): void {
  const closing = session?.closing
  if (session && closing && closing.drained === drained && closing.timer === undefined) {
    // Unsubscribe schedules the host's grace first; retain the admission fence until it expires.
    closing.timer = setTimeout(() => {
      if (session.closing === closing) {
        session.closing = undefined
      }
    }, MOBILE_SOFT_LEAVE_GRACE_MS)
    closing.timer.unref?.()
  }
}

export function drainTerminalInputSequence(
  session: DrainableSequence | undefined,
  signal: AbortSignal
): Promise<void> | undefined {
  if (!session?.strict?.pending) {
    return
  }
  if (session.closing) {
    return session.closing.drained
  }
  const strict = session.strict
  let leave: TerminalInputSequenceLeave
  const deadline = new AbortController()
  const timer = setTimeout(() => deadline.abort(), 1_000)
  timer.unref?.()
  const drained = waitForPromiseWithSignal(session.tail, AbortSignal.any([signal, deadline.signal]))
    .catch(() => {
      if (deadline.signal.aborted && session.closing === leave) {
        strict.blocked = true
      }
    })
    .finally(() => clearTimeout(timer))
  leave = { drained }
  session.closing = leave
  return drained
}

import type { InputAck, InputReply, NumberedInput } from '#shared/terminal/input/numbered-input'
import { SessionInputClosedError, SessionNotFoundError } from '../protocol/daemon-errors'
import type { Session } from './session'
import type { SubprocessHandle } from './session-subprocess-handle'
import { errorMessage } from '#shared/errors/error-message'
import type { CreateOrAttachOptions } from '../terminal-host/terminal-host-create-contract'

type SessionInputPath = {
  subprocess: SubprocessHandle
  viewer: CreateOrAttachOptions['streamClient'] | null
}

type SessionInputOwner = Pick<Session, 'isAlive' | 'sessionId'>

// Keyed by Session so an exited or replaced generation can never answer for its successor.
const inputPaths = new WeakMap<SessionInputOwner, SessionInputPath>()

/** Watch for a live child whose PTY master stops taking input, and tell its current viewer. */
export function trackSessionInput(
  session: Session,
  subprocess: SubprocessHandle,
  report?: (event: string, details: Record<string, unknown>) => void
): void {
  const path: SessionInputPath = { subprocess, viewer: null }
  inputPaths.set(session, path)
  subprocess.onInputClosed?.((reason, error) => {
    if (!session.isAlive) {
      return
    }
    try {
      report?.('pty-input-closed', {
        sessionId: session.sessionId,
        reason,
        ...(error === undefined ? {} : { error: errorMessage(error) })
      })
    } catch {
      // Diagnostics must never stop the viewer from learning input is gone.
    }
    path.viewer?.onInputClosed?.(session.incarnationId)
  })
}

/** Attach replaces every earlier viewer, so only the latest one is told. */
export function attachSessionInputViewer(
  session: Session,
  viewer: CreateOrAttachOptions['streamClient']
): void {
  const path = inputPaths.get(session)
  if (path) {
    path.viewer = viewer
  }
}

export function isSessionInputClosed(session: SessionInputOwner): boolean {
  return session.isAlive && inputPaths.get(session)?.subprocess.isInputClosed?.() === true
}

export function assertSessionInputOpen(session: SessionInputOwner): void {
  if (!session.isAlive) {
    throw new SessionNotFoundError(session.sessionId)
  }
  if (isSessionInputClosed(session)) {
    throw new SessionInputClosedError(session.sessionId)
  }
}

/** Dropping bytes a retired master cannot take would let every caller report delivery. */
export function writeSessionInput(session: Session, data: string): boolean {
  assertSessionInputOpen(session)
  const accepted = session.write(data) !== false
  // A native write failure during this call also retires the master.
  assertSessionInputOpen(session)
  return accepted
}

type Stream = {
  applied: number
  failed?: boolean
  liveGaps?: Set<number>
  lastUsed: number
  reply?: InputReply
  bytes: number
  timer?: NodeJS.Timeout
}

const streamsBySession = new WeakMap<Session, Map<string, Stream>>()

function makeRoom(session: Session, streams: Map<string, Stream>, now: number): boolean {
  if (streams.size < 64) {
    return true
  }
  let oldest: [string, Stream] | undefined
  for (const entry of streams) {
    if (!oldest || entry[1].lastUsed < oldest[1].lastUsed) {
      oldest = entry
    }
  }
  if (!oldest || now - oldest[1].lastUsed < 300_000) {
    return false
  }
  session.inputHistoryIncomplete = true
  return streams.delete(oldest[0])
}

function confirm(state: Stream, ack: Omit<InputAck, 'applied'>): void {
  clearTimeout(state.timer)
  state.timer = undefined
  state.bytes = 0
  const reply = state.reply
  state.reply = undefined
  reply?.({ ...ack, applied: state.applied })
}

export function writeNumberedSessionInput(
  session: Session,
  data: string,
  frame: NumberedInput,
  reply: InputReply
): boolean {
  const { stream, shell, seq, resumed } = frame
  if (session.incarnationId !== shell) {
    reply({ stream, shell, applied: 0, reason: 'other-shell' })
    return false
  }
  let streams = streamsBySession.get(session)
  if (!streams) {
    streams = new Map()
    streamsBySession.set(session, streams)
  }
  const now = performance.now()
  let state = streams.get(stream)
  if (!state) {
    if (
      seq !== 1 ||
      (session.inputHistoryIncomplete && resumed) ||
      !makeRoom(session, streams, now)
    ) {
      reply({ stream, shell, applied: 0, reason: 'unknown' })
      return false
    }
    state = { applied: 0, bytes: 0, lastUsed: now }
    streams.set(stream, state)
  }
  state.lastUsed = now
  state.reply = reply
  if (state.failed || seq !== state.applied + 1) {
    const reason = state.failed ? 'closed' : seq > state.applied ? 'gap' : undefined
    // Live keys were already observed at submission, even if they arrived out of order.
    if (reason === 'gap' && !resumed) {
      state.liveGaps ??= new Set()
      state.liveGaps.add(seq)
    }
    confirm(state, { stream, shell, reason })
    return false
  }
  const observed = state.liveGaps?.delete(seq)
  state.applied = seq
  try {
    if (data) {
      state.failed = !writeSessionInput(session, data)
    } else {
      assertSessionInputOpen(session)
    }
  } catch {
    state.failed = true
  }
  if (state.failed) {
    state.applied--
  }
  state.bytes += Buffer.byteLength(data)
  if (state.failed || seq === 1 || resumed || state.bytes >= 256 * 1024) {
    confirm(state, {
      stream,
      shell,
      ...(state.failed ? { reason: 'closed' } : resumed && !observed && { accepted: true })
    })
  } else {
    state.timer ??= setTimeout(() => confirm(state, { stream, shell }), 2000)
  }
  return !state.failed
}

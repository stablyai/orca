import type { TerminalGitHubPRLink } from '../../../shared/terminal/links/terminal-github-pr-link-detector'
import type { ProgramResumeChange } from '../../../shared/program-resume/command'
import type { PtyIncarnationId } from '../../../shared/terminal/pty/lifecycle/pty-incarnation'
import type { TerminalExitCause } from '../../../shared/terminal/pty/lifecycle/terminal-exit-cause'

export type DataEvent = {
  type: 'event'
  event: 'data'
  sessionId: string
  payload: {
    data: string
    seq?: number
    rawLength?: number
    transformed?: boolean
    /** Legacy v23 name retained for old adapter fixtures. */
    sequenceChars?: number
  }
}

export type ExitEvent = {
  type: 'event'
  event: 'exit'
  sessionId: string
  /** Older daemons omit cause; treat it as unknown instead of inferring a cause from the exit code (STA-4536). */
  payload: { code: number; incarnationId?: PtyIncarnationId; cause?: TerminalExitCause }
}

export type TerminalErrorEvent = {
  type: 'event'
  event: 'terminalError'
  sessionId: string
  payload: { message: string }
}

// Handoffs and gaps must share byte-stream order; older mains tolerate unknown events.

/** Transfer scan authority at this stream position, including incomplete escapes and deferred subscriptions. */
export type SessionBackgroundMarkerEvent = {
  type: 'event'
  event: 'sessionBackgroundMarker'
  sessionId: string
  payload: {
    background: boolean
    scanSeedAnsi?: string
    mode2031PendingSubscribe?: true
  }
}

/** Only the monitoring stream loses bytes; the daemon emulator retains the complete terminal model. */
export type DataGapEvent = {
  type: 'event'
  event: 'dataGap'
  sessionId: string
  payload: { droppedChars: number; sequenceChars?: number }
}

/** Daemon-authoritative notifications; main retains title/status scanning to include its synthetic frames. */
export type DaemonTransientFact =
  | { kind: 'bell' }
  | { kind: 'command-finished'; exitCode: number | null }
  | { kind: 'pr-link'; link: TerminalGitHubPRLink }
  | { kind: '2031-subscribe' }
  | { kind: '2031-unsubscribe' }
  /** The foreground process exited or a late lookup found an agent; older mains ignore unknown kinds. */
  | { kind: 'foreground-changed' }
  /** The terminal's verified OSC 7577 command; null once its program ends. Resent on every attach. */
  | ({ kind: 'program-resume' } & ProgramResumeChange)

export type TransientFactEvent = {
  type: 'event'
  event: 'transientFact'
  sessionId: string
  payload: DaemonTransientFact
}

/** The child may still run, but its PTY master no longer takes input; older mains ignore this. */
export type InputClosedEvent = {
  type: 'event'
  event: 'inputClosed'
  sessionId: string
  payload: { incarnationId: PtyIncarnationId }
}

/** Terminals moved to a newer daemon; this daemon stays up only for live chats. Older mains ignore this. */
export type RetainedForChatsEvent = {
  type: 'event'
  event: 'retainedForChats'
  sessionId: ''
  payload: Record<string, never>
}

/** Another client took over or blurred this session; older mains ignore this. */
export type FocusInvalidatedEvent = {
  type: 'event'
  event: 'focusInvalidated'
  sessionId: string
  payload: Record<string, never>
}

export type DaemonEvent =
  | DataEvent
  | ExitEvent
  | TerminalErrorEvent
  | SessionBackgroundMarkerEvent
  | DataGapEvent
  | TransientFactEvent
  | InputClosedEvent
  | RetainedForChatsEvent
  | FocusInvalidatedEvent

import type { ProgramResumeChange } from '../../../shared/program-resume/command'
import type { TerminalGitHubPRLink } from '../../../shared/terminal/links/terminal-github-pr-link-detector'

export type PtyDataEvent = {
  id: string
  data: string
  sequenceChars?: number
  transformed?: boolean
  seq?: number
  /** The emitting provider already fed this chunk to the runtime through configure().onData. */
  runtimeFed?: true
}

/** Notification fact observed while the thinning transport owned scan authority for this PTY. */
export type PtyTransientFact =
  | { kind: 'bell' }
  | { kind: 'command-finished'; exitCode: number | null }
  | { kind: 'pr-link'; link: TerminalGitHubPRLink }
  | { kind: '2031-subscribe' }
  | { kind: '2031-unsubscribe' }
  | { kind: 'foreground-changed' }
  | ({ kind: 'program-resume' } & ProgramResumeChange)

export type PtyBackgroundStreamEvent =
  | {
      id: string
      kind: 'backgroundMarker'
      background: boolean
      scanSeedAnsi?: string
      mode2031PendingSubscribe?: true
    }
  | { id: string; kind: 'dataGap'; droppedChars: number; sequenceChars?: number }
  | { id: string; kind: 'transientFact'; fact: PtyTransientFact }

export type PtyWriteUnavailableEvent = {
  id: string
  /** Order of the daemon connection whose drop caused this; absent when a live connection refused input. */
  lostConnection?: number
  /** The program may still run, but its terminal takes no more input; remounting cannot reopen it. */
  inputClosed?: true
}

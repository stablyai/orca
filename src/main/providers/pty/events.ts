import type { PtyProviderBufferSnapshot } from './provider-contract'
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

export type PtyAttachScreen = Pick<
  PtyProviderBufferSnapshot,
  'data' | 'cols' | 'rows' | 'pendingEscapeTailAnsi' | 'kittyKeyboardFlags' | 'terminalOwner'
> & {
  connection?: number
  /** Where the provider's own count was when it captured the screen; main's count can differ. */
  providerSeq?: number
}

export type PtyBackgroundStreamEvent =
  | { kind: 'attachScreen'; id: string; screen: PtyAttachScreen }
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

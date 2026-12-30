import type {
  OrcaAccountApprovalPrompt,
  OrcaAccountServerStatus
} from '../../../shared/orca-account-server-sign-in'

/** The host's sign-in from this window: none, its page waiting on approval, or why it stopped. */
export type BotHostSignInView =
  | { phase: 'idle' }
  | { phase: 'starting' }
  | { phase: 'waiting'; prompt: OrcaAccountApprovalPrompt }
  | { phase: 'failed'; error: string }

export type BotHostAccountEntry = {
  status: OrcaAccountServerStatus | null
  // A read has finished, so a null status means unknown rather than not read yet.
  settled: boolean
  reading: Promise<boolean> | null
  // Mounted views of this host; they share one set of change listeners.
  viewers: number
  stopListening: (() => void) | null
  signIn: BotHostSignInView
  // The flow this window started; a newer start or a cancel replaces it.
  flowId: string | null
  // Bumped on start/cancel so a start reply arriving after cancel is cancelled instead of followed.
  startAttempt: number
}

export const IDLE: BotHostSignInView = { phase: 'idle' }

export function newBotHostAccountEntry(): BotHostAccountEntry {
  return {
    status: null,
    settled: false,
    reading: null,
    viewers: 0,
    stopListening: null,
    signIn: IDLE,
    flowId: null,
    startAttempt: 0
  }
}

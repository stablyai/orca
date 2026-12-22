import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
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

export type BotHostAccountReadOptions = {
  fresh?: boolean
  signal?: AbortSignal
  /** Nobody asked for this read, so it must not wake an idle WSL host. */
  background?: boolean
}

export type BotHostAccountEntry = {
  status: OrcaAccountServerStatus | null
  // A read has finished, so a null status means unknown rather than not read yet.
  settled: boolean
  reading: Promise<boolean> | null
  // The host changed after the read under way was sent, so its answer may already be old.
  changedWhileReading: boolean
  signIn: BotHostSignInView
  // The flow this window started; a newer start or a cancel replaces it.
  flowId: string | null
  // Bumped on start/cancel so a start reply arriving after cancel is cancelled instead of followed.
  startAttempt: number
}

export const IDLE: BotHostSignInView = { phase: 'idle' }

export const hosts = new Map<ExecutionHostId, BotHostAccountEntry>()
const listeners = new Set<() => void>()
// Bumped on every change, so a view over several hosts re-reads them together.
let version = 0

export function accountsVersion(): number {
  return version
}

export function hostEntryOf(hostId: ExecutionHostId): BotHostAccountEntry {
  let entry = hosts.get(hostId)
  if (!entry) {
    entry = {
      status: null,
      settled: false,
      reading: null,
      changedWhileReading: false,
      signIn: IDLE,
      flowId: null,
      startAttempt: 0
    }
    hosts.set(hostId, entry)
  }
  return entry
}

export function notify(): void {
  version++
  listeners.forEach((listener) => listener())
}

export function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

import { translate } from '@/i18n/i18n'
import {
  publishStructuredAgentSessionSends,
  type DelayedChatSend,
  findStructuredAgentSessionPendingSend
} from '../structured-agent-session-pending-sends'
import { stopStructuredAgentSessionPendingSend } from './structured-agent-session-send-runtime'
import {
  noteUnissuedTimer,
  wasUnissuedTimer,
  type ChatTimerRecord,
  type TimerStore
} from './delayed-chat-storage'

// A failed IndexedDB write must not revive the revision the person stopped or cancelled.
// Keep only IDs and intent in the synchronous journal, never the draft.
type Intent = 'hold' | 'cancel'
const fallback = new Map<string, Intent>()
const keyFor = (record: ChatTimerRecord) =>
  `orca:chatTimer:withdraw:${record.id}:${record.revision}`

export function timerWithdrawal(record: ChatTimerRecord): Intent | undefined {
  const key = keyFor(record)
  const local = fallback.get(key)
  if (local === 'cancel') {
    return local
  }
  try {
    const intent = localStorage.getItem(key)
    if (intent === 'cancel' || intent === 'hold') {
      return intent
    }
  } catch {
    // A window without local storage can still stop its own timers.
  }
  return local
}

export function unsavedWithdrawal(record: ChatTimerRecord) {
  return fallback.get(keyFor(record))
}

export function storageError(sessionId: string, record?: ChatTimerRecord) {
  // A volatile withdrawal has a persistent, actionable warning on its own row.
  if (record && unsavedWithdrawal(record)) {
    return
  }
  publishStructuredAgentSessionSends(sessionId, {
    notice: translate(
      'chatTimer.storage',
      'Couldn’t save the timer. Check the message before trying again.'
    )
  })
}

// The final write and an overlapping dismissal compete for the same revision.
export function timerIssue(store: TimerStore, claim: ChatTimerRecord) {
  const issued = { ...claim, revision: claim.revision + 1, issued: true as const }
  let committing: Promise<boolean> | undefined
  return {
    commit: async () => {
      if (
        committing ||
        store.isCurrent?.() === false ||
        timerWithdrawal(claim) ||
        wasUnissuedTimer(claim)
      ) {
        return false
      }
      committing = store.replace(claim, issued)
      return (await committing) && store.isCurrent?.() !== false
    },
    // Stop can settle the local reservation while IndexedDB still owns the write.
    settledRecord: async () => ((await committing?.catch(() => false)) ? issued : claim)
  }
}

export async function ownsTimerClaim(store: TimerStore, claim: ChatTimerRecord) {
  const saved = await store.read(claim.id)
  return (
    saved?.state === 'sending' &&
    saved.revision === claim.revision &&
    saved.claimId === claim.claimId &&
    store.isCurrent?.() !== false &&
    !timerWithdrawal(claim)
  )
}

export function withdrawTimer(record: ChatTimerRecord, intent: Intent) {
  const key = keyFor(record)
  if (intent === 'hold' && timerWithdrawal(record) === 'cancel') {
    return
  }
  try {
    localStorage.setItem(key, intent)
    fallback.delete(key)
  } catch {
    fallback.set(key, intent)
  }
}

export function clearWithdrawal(record: ChatTimerRecord) {
  const key = keyFor(record)
  fallback.delete(key)
  try {
    localStorage.removeItem(key)
  } catch {
    // A committed revision change makes the old key inert.
  }
}

export async function removeWithdrawn(record: ChatTimerRecord, store: TimerStore) {
  withdrawTimer(record, 'cancel')
  const deleted = await store.replace(record, null)
  if (deleted) {
    clearWithdrawal(record)
  }
  return deleted
}

// Cover page hide during the insert as well as a failed rollback after commit.
export async function insertTimer(store: TimerStore, record: ChatTimerRecord, signal: AbortSignal) {
  const abort = () => withdrawTimer(record, 'cancel')
  signal.addEventListener('abort', abort, { once: true })
  try {
    if (!(await store.replace(null, record))) {
      clearWithdrawal(record)
      return false
    }
    if (signal.aborted || store.isCurrent?.() === false) {
      await removeWithdrawn(record, store)
      return false
    }
    return true
  } catch (error) {
    abort()
    throw error
  } finally {
    signal.removeEventListener('abort', abort)
  }
}

// From the start of the storage write until dispatch is handed to the live sender.
export const claiming = new WeakMap<DelayedChatSend, ChatTimerRecord>()
export const pendingDispatch = new WeakMap<DelayedChatSend, string>()

export function withdrawOnHide(row: DelayedChatSend, sessionId: string, record: ChatTimerRecord) {
  const claim = claiming.get(row)
  if (claim) {
    noteUnissuedTimer(claim)
    return
  }
  const messageId = pendingDispatch.get(row)
  if (
    messageId &&
    findStructuredAgentSessionPendingSend(sessionId, messageId)?.issued === false &&
    stopStructuredAgentSessionPendingSend(sessionId, messageId)
  ) {
    noteUnissuedTimer(record)
  }
}

export async function recoverTimer(
  saved: ChatTimerRecord,
  store: TimerStore,
  current: DelayedChatSend | undefined,
  onError: () => void
): Promise<ChatTimerRecord | null> {
  const withdrawal = timerWithdrawal(saved)
  if (current && current.revision > saved.revision) {
    return null
  }
  if (withdrawal === 'cancel') {
    try {
      if ((await removeWithdrawn(saved, store)) && current?.revision === saved.revision) {
        current.detach()
      }
      return null
    } catch {
      onError()
      if (!unsavedWithdrawal(saved)) {
        if (current?.revision === saved.revision) {
          current.detach()
        }
        return null
      }
      return { ...saved, state: 'held' }
    }
  }
  const withdrawn = wasUnissuedTimer(saved) || withdrawal === 'hold'
  if (current?.revision === saved.revision && !withdrawn) {
    return null
  }
  if (!withdrawn && (saved.state !== 'armed' || saved.dueAt > Date.now())) {
    return saved
  }
  const held = { ...saved, issued: undefined, revision: saved.revision + 1, state: 'held' as const }
  try {
    if (!(await store.replace(saved, held))) {
      return null
    }
    clearWithdrawal(saved)
    return held
  } catch {
    onError()
    return { ...saved, state: 'held' }
  }
}

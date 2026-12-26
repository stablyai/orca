import { useSyncExternalStore } from 'react'
import { createNonSecureContextUuid as createUuidV4 } from '../../../../../../src/shared/identifiers/non-secure-context-uuid'
import type { AgentJournalSkillRef } from '../../../../../../src/shared/agent-session/journal/agent-session-journal-types'
import type { StructuredAgentSessionTargetSelection } from '../../../../../../src/shared/agent-session/requests/structured-agent-session-send-mutation'
import type { PendingNativeChatImage } from '../attachments/mobile-native-chat-image-attachment'
import type { PendingNativeChatFile } from '../attachments/mobile-native-chat-file-attachment'
import { saveMobileNativeChatDraft } from '../drafts/mobile-native-chat-draft-persistence'
import { createListenerSet } from '../../../../../../src/shared/collections/listener-set'

/** A message sent while the desktop was out: it waits on the phone and never sat in the composer. */
export type MobileNativeChatOfflineSend = {
  readonly id: string
  /** Send order, kept so messages that come back late line up as they were sent. */
  readonly seq: number
  readonly text: string
  /** A returned reply is tied to the session whose transcript supplied its quote. */
  readonly sessionId?: string
  /** The most recent structured operation whose acceptance can retire this returned reply. */
  readonly clientMessageId?: string
  readonly priorClientMessageIds?: readonly string[]
  readonly replySourceMessageId?: string
  readonly alternate?: true
  readonly goal?: true
  readonly images: readonly PendingNativeChatImage[]
  readonly files: readonly PendingNativeChatFile[]
  readonly skills: readonly AgentJournalSkillRef[]
  readonly skillOrigin: string | null
  readonly targetSelection?: StructuredAgentSessionTargetSelection
  /** Set once it may only go on a tap: its send didn't go through, or Orca closed before it went. */
  readonly paused?: 'failed' | 'closed' | 'unconfirmed'
  /** On its way: it keeps its place until the send settles, but takes no new action. */
  readonly sending?: true
  readonly editKey?: string
}

const NO_SENDS: readonly MobileNativeChatOfflineSend[] = []
const queues = new Map<string, readonly MobileNativeChatOfflineSend[]>()
const listeners = createListenerSet()
let nextSeq = 0

export function nextMobileNativeChatOfflineSendSeq(): number {
  return nextSeq++
}

export function currentMobileNativeChatOfflineSendSeq(): number {
  return nextSeq
}

export function updateMobileNativeChatOfflineQueue(
  scope: string,
  update: (
    current: readonly MobileNativeChatOfflineSend[]
  ) => readonly MobileNativeChatOfflineSend[],
  persist = true
): void {
  const current = queues.get(scope) ?? NO_SENDS
  const next = update(current)
  if (next === current) {
    return
  }
  if (next.length === 0) {
    queues.delete(scope)
  } else {
    queues.set(scope, next)
  }
  listeners.notify()
  // Saved with the tab's chat draft, so a message queued before a kill comes back.
  if (persist) {
    saveMobileNativeChatDraft(scope, 'immediate')
  }
}

export function mobileNativeChatOfflineSendScopes(): string[] {
  return [...queues.keys()]
}

export function readMobileNativeChatOfflineSends(
  scope: string | null
): readonly MobileNativeChatOfflineSend[] {
  return scope ? (queues.get(scope) ?? NO_SENDS) : NO_SENDS
}

export function queueMobileNativeChatOfflineSend(
  scope: string,
  send: Omit<MobileNativeChatOfflineSend, 'id' | 'seq' | 'editKey'>
): void {
  updateMobileNativeChatOfflineQueue(scope, (current) => [
    ...current,
    { ...send, id: createUuidV4(), seq: nextSeq++ }
  ])
}

export function useMobileNativeChatOfflineSends(
  scope: string | null
): readonly MobileNativeChatOfflineSend[] {
  return useSyncExternalStore(listeners.subscribe, () => readMobileNativeChatOfflineSends(scope))
}

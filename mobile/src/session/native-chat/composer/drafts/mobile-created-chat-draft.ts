import { mobileNativeChatScopeKey } from '../../conversation/mobile-native-chat-scope-key'
import {
  returnMobileNativeChatMessageToComposer,
  type MobileReturnedMessageBlocks
} from '../delivery/mobile-native-chat-message-hand-back'
import { readMobileNativeChatDraftInputs } from './mobile-native-chat-draft-inputs'
import { flushMobileNativeChatDraftSave } from './mobile-native-chat-draft-persistence'
import {
  readMobileNativeChatDraftText,
  setMobileNativeChatDraftText
} from './mobile-native-chat-draft-store'

export type MobileCreatedSessionMessageDraft = {
  attachmentIdPrefix: string
  blocks: MobileReturnedMessageBlocks
}

const MAX_QUEUED_SESSION_DRAFTS = 16
const queuedSessionDrafts = new Map<string, MobileCreatedSessionMessageDraft>()

/** Prefills a newly created structured chat's composer without overwriting text the user already typed. */
export async function seedMobileCreatedChatDraft(
  hostId: string | undefined,
  worktreeId: string,
  tabId: string | undefined,
  text: string | undefined
): Promise<void> {
  const draft = text?.trim()
  if (!hostId || !tabId || !draft) {
    return
  }
  const scope = mobileNativeChatScopeKey(hostId, worktreeId, tabId)
  if (!scope) {
    return
  }
  setMobileNativeChatDraftText(scope, (current) => (current === '' ? draft : current))
  await flushMobileNativeChatDraftSave(scope).catch(() => {})
}

export function seedMobileCreatedChatMessageDraft(
  hostId: string | undefined,
  worktreeId: string,
  tabId: string | undefined,
  draft: MobileCreatedSessionMessageDraft
): void {
  const scope = hostId && tabId ? mobileNativeChatScopeKey(hostId, worktreeId, tabId) : null
  if (
    !scope ||
    readMobileNativeChatDraftText(scope) !== '' ||
    readMobileNativeChatDraftInputs(scope).images.length > 0
  ) {
    return
  }
  returnMobileNativeChatMessageToComposer(scope, draft.attachmentIdPrefix, draft.blocks)
  void flushMobileNativeChatDraftSave(scope).catch(() => {})
}

export function queueMobileCreatedSessionDraft(
  hostId: string | undefined,
  worktreeId: string,
  sessionId: string,
  draft: MobileCreatedSessionMessageDraft
): void {
  if (!hostId || !sessionId) {
    return
  }
  const key = `${hostId}\0${worktreeId}\0${sessionId}`
  queuedSessionDrafts.delete(key)
  queuedSessionDrafts.set(key, draft)
  if (queuedSessionDrafts.size > MAX_QUEUED_SESSION_DRAFTS) {
    const oldest = queuedSessionDrafts.keys().next().value
    if (oldest !== undefined) {
      queuedSessionDrafts.delete(oldest)
    }
  }
}

export function applyQueuedMobileCreatedSessionDraft(
  hostId: string | undefined,
  worktreeId: string,
  sessionId: string | null | undefined,
  tabId: string | null | undefined
): void {
  if (!hostId || !sessionId || !tabId) {
    return
  }
  const key = `${hostId}\0${worktreeId}\0${sessionId}`
  const draft = queuedSessionDrafts.get(key)
  if (!draft) {
    return
  }
  queuedSessionDrafts.delete(key)
  seedMobileCreatedChatMessageDraft(hostId, worktreeId, tabId, draft)
}

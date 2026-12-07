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

export const MOBILE_DATA_IMAGE_URL_RE = /^data:image\/[a-z0-9.+-]+;base64,/i
export const isTransferableMobileImageBlock = (b: MobileReturnedMessageBlocks[number]): boolean =>
  b.type === 'image-ref' && Boolean(b.path || (b.url && MOBILE_DATA_IMAGE_URL_RE.test(b.url)))

export type MobileCreatedSessionMessageDraft = {
  attachmentIdPrefix: string
  blocks: MobileReturnedMessageBlocks
  uncopyableImages?: number
}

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

function seedDraft(scope: string | null, draft: MobileCreatedSessionMessageDraft): void {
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

export function attachMobileCreatedChatDraft(
  hostId: string | undefined,
  worktreeId: string,
  tabId: string | undefined,
  targetId: string,
  draft: MobileCreatedSessionMessageDraft
): void {
  if (tabId) {
    return seedDraft(hostId ? mobileNativeChatScopeKey(hostId, worktreeId, tabId) : null, draft)
  }
  if (!hostId || !targetId) {
    return
  }
  const key = `${hostId}\0${worktreeId}\0${targetId}`
  queuedSessionDrafts.delete(key)
  queuedSessionDrafts.set(key, draft)
  if (queuedSessionDrafts.size > 16) {
    queuedSessionDrafts.delete(queuedSessionDrafts.keys().next().value!)
  }
}

export function applyQueuedMobileCreatedSessionDraft(
  hostId: string | undefined,
  worktreeId: string,
  targetId: string | null | undefined,
  tabId: string | null | undefined
): void {
  const key = hostId && targetId && tabId ? `${hostId}\0${worktreeId}\0${targetId}` : null
  const draft = key ? queuedSessionDrafts.get(key) : undefined
  if (key && draft && hostId && tabId) {
    queuedSessionDrafts.delete(key)
    seedDraft(mobileNativeChatScopeKey(hostId, worktreeId, tabId), draft)
  }
}

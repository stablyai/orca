import { translate } from '../../../../i18n/mobile-i18n'
import { mobileNativeChatScopeKey } from '../../conversation/mobile-native-chat-scope-key'
import {
  returnMobileNativeChatMessageToComposer,
  type MobileReturnedMessageBlocks
} from '../delivery/mobile-native-chat-message-hand-back'
import { readMobileNativeChatDraftInputs } from './mobile-native-chat-draft-inputs'
import {
  flushMobileNativeChatDraftSave,
  loadMobileNativeChatDrafts
} from './mobile-native-chat-draft-persistence'
import {
  readMobileNativeChatDraftText,
  setMobileNativeChatDraftText
} from './mobile-native-chat-draft-store'

export const MOBILE_DATA_IMAGE_URL_RE = /^data:image\/[a-z0-9.+-]+;base64,./i
export const isTransferableMobileImageBlock = (b: MobileReturnedMessageBlocks[number]): boolean =>
  b.type === 'image-ref' && Boolean(b.path || (b.url && MOBILE_DATA_IMAGE_URL_RE.test(b.url)))

export type MobileCreatedSessionMessageDraft = {
  attachmentIdPrefix: string
  blocks: MobileReturnedMessageBlocks
  uncopyableImages?: number
}

const queuedSessionDrafts = new Map<string, MobileCreatedSessionMessageDraft>()

/** Prefills a newly created structured chat's composer without overwriting text the user already typed. False unless that exact text persisted. */
export async function seedMobileCreatedChatDraft(
  hostId: string | undefined,
  worktreeId: string,
  tabId: string | undefined,
  text: string | undefined
): Promise<boolean> {
  const draft = text?.trim()
  if (!hostId || !tabId || !draft) {
    return false
  }
  const scope = mobileNativeChatScopeKey(hostId, worktreeId, tabId)
  if (!scope) {
    return false
  }
  if (!(await loadMobileNativeChatDrafts(hostId, worktreeId).catch(() => false))) {
    return false
  }
  const inputs = readMobileNativeChatDraftInputs(scope)
  if (
    readMobileNativeChatDraftText(scope) === '' &&
    inputs.images.length === 0 &&
    inputs.files.length === 0
  ) {
    setMobileNativeChatDraftText(scope, draft, 'seed')
  }
  if (readMobileNativeChatDraftText(scope) !== draft) {
    return false
  }
  return flushMobileNativeChatDraftSave(scope, draft).catch(() => false)
}

export const mobileCreatedChatDraftBlockedMessage = (): string =>
  translate(
    'chat.newChat.draftNotAdded',
    "The new chat already has input, so the message wasn't added."
  )

function seedDraft(
  scope: string | null,
  draft: MobileCreatedSessionMessageDraft
): 'seeded' | 'blocked' | 'skipped' {
  if (!scope) {
    return 'skipped'
  }
  if (
    readMobileNativeChatDraftText(scope) !== '' ||
    readMobileNativeChatDraftInputs(scope).images.length > 0
  ) {
    return 'blocked'
  }
  returnMobileNativeChatMessageToComposer(scope, draft.attachmentIdPrefix, draft.blocks)
  void flushMobileNativeChatDraftSave(scope).catch(() => {})
  return 'seeded'
}

export function attachMobileCreatedChatDraft(
  hostId: string | undefined,
  worktreeId: string,
  tabId: string | undefined,
  targetId: string,
  draft: MobileCreatedSessionMessageDraft
): 'seeded' | 'blocked' | 'skipped' | 'queued' {
  if (tabId) {
    return seedDraft(hostId ? mobileNativeChatScopeKey(hostId, worktreeId, tabId) : null, draft)
  }
  if (!hostId || !targetId) {
    return 'skipped'
  }
  const key = `${hostId}\0${worktreeId}\0${targetId}`
  queuedSessionDrafts.delete(key)
  queuedSessionDrafts.set(key, draft)
  if (queuedSessionDrafts.size > 16) {
    queuedSessionDrafts.delete(queuedSessionDrafts.keys().next().value!)
  }
  return 'queued'
}

export function applyQueuedMobileCreatedSessionDraft(
  hostId: string | undefined,
  worktreeId: string,
  targetId: string | null | undefined,
  tabId: string | null | undefined
): 'seeded' | 'blocked' | 'skipped' {
  const key = hostId && targetId && tabId ? `${hostId}\0${worktreeId}\0${targetId}` : null
  const draft = key ? queuedSessionDrafts.get(key) : undefined
  const result =
    key && draft && hostId && tabId
      ? seedDraft(mobileNativeChatScopeKey(hostId, worktreeId, tabId), draft)
      : 'skipped'
  if (key && result !== 'skipped') {
    queuedSessionDrafts.delete(key)
  }
  return result
}

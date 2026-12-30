import type {
  QueuedEditLease,
  QueuedEditLeaseLoss
} from '../../../../../../src/shared/native-chat/input/queued-messages/queued-message-edit-lease'
import type { MobileStructuredAgentMutate } from '../../agent-session/use-mobile-structured-agent-mutation'
import type { MobileQueuedMessageCard } from './mobile-structured-queued-message-cards'
import {
  mobileQueuedEditValueKey,
  sameMobileQueuedEditImage
} from './mobile-queued-message-edit-value'
import {
  type MobileNativeChatDraftInputs,
  type MobileNativeChatDraftDestination,
  closeMobileNativeChatEditInputs,
  readMobileNativeChatDraftInputs,
  updateMobileNativeChatDraftInputs
} from '../../composer/drafts/mobile-native-chat-draft-inputs'
import type { AgentSessionQueuedMessage } from '../../../../../../src/shared/agent-session/requests/agent-session-queued-message-wire'
import type { AgentJournalSubmission } from '../../../../../../src/shared/agent-session/journal/agent-session-journal-types'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import { pickedSkillsInText } from '../../../../../../src/shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  queuedEditKeptImages,
  queuedEditTextForKeptImages,
  type QueuedMessageImageBlock
} from '../../../../../../src/shared/native-chat/input/queued-messages/queued-message-edit'
import { moveCountedNativeChatToken } from '../../../../../../src/shared/native-chat/input/composer/native-chat-picker-use-lookup'
import { appendReturnedDraftText } from '../../../../../../src/shared/native-chat/input/drafts/returned-draft-text'
import {
  setMobileNativeChatDraftText,
  type MobileComposerWriter
} from '../../composer/drafts/mobile-native-chat-draft-store'
import { translate } from '../../../../i18n/mobile-i18n'
import { nativeChatTextWithFileReferences } from '../../composer/attachments/mobile-native-chat-file-attachment'

export type MobileQueuedMessageInlineEditor = {
  messageId: string
  scopeKey: string
  client: RpcClient | null
  sessionId: string | null
  agent?: string
  imagesCapable: boolean
  text: string
  saving: boolean
  canSave: boolean
  insertDictation?: (insert: (draft: string) => string) => boolean
  change: (text: string) => void
  /** Lets a skill picked during the edit keep reading as chat, as a composer pick does. */
  pickSkill?: (token: string) => void
  save: () => Promise<boolean>
  removeImage: (id: string) => void
  cancel: () => void
}

export type MobileQueuedEditAttempt = {
  phase: 'pending' | 'unknown'
  expected: string
  fingerprint: string
  body: AgentSessionQueuedMessage['body']
  text: string
  inputs: MobileNativeChatDraftInputs
  key: string
}
export function mobileQueuedEditSaving(edit: MobileQueuedEditDraft): boolean {
  return edit.attempt?.phase === 'pending'
}

export type MobileQueuedEditDraft = {
  scope: string
  client: RpcClient
  sessionId: string
  published: {
    cards: readonly MobileQueuedMessageCard[]
    messages: readonly AgentSessionQueuedMessage[] | null
    submissions: readonly AgentJournalSubmission[]
  }
  scopeKey: string
  destination: MobileNativeChatDraftDestination | null
  handBackText: ((text: string) => boolean) | undefined
  messageId: string
  body: AgentSessionQueuedMessage['body']
  text: string
  fingerprint: string
  baseKey: string
  kept: {
    image: MobileNativeChatDraftInputs['images'][number]
    block: ReturnType<typeof queuedEditKeptImages>[number]['block']
  }[]
  uncertain: boolean
  leaseLoss?: QueuedEditLeaseLoss
  attempt?: MobileQueuedEditAttempt
  closed: boolean
  pendingClose: boolean
  lease: QueuedEditLease
}

export function closeMobileQueuedEditDraft(
  edit: MobileQueuedEditDraft,
  handBack: boolean,
  notice?: (text: string) => void
): void {
  if (edit.closed) {
    return
  }
  edit.closed = true
  edit.lease.end()
  if (handBack && (edit.destination?.active ?? true)) {
    const inputs = readMobileNativeChatDraftInputs(edit.scopeKey)
    // An emptied edit has nothing to hand back.
    const attached = inputs.images.length + inputs.files.length + (inputs.pending ?? 0)
    const emptied = !edit.text.trim() && attached === 0
    const dirty =
      !emptied && (edit.uncertain || mobileQueuedEditValueKey(edit.text, inputs) !== edit.baseKey)
    const kept = edit.kept.filter((entry) =>
      inputs.images.some((image) => sameMobileQueuedEditImage(entry.image, image))
    )
    const text = dirty
      ? queuedEditTextForKeptImages(
          edit.text,
          inputs.images.map(({ id }) => id),
          inputs.images
            .filter((image) => !kept.some((entry) => sameMobileQueuedEditImage(entry.image, image)))
            .map(({ id }) => id)
        )
      : ''
    if (dirty && edit.destination) {
      const { scope } = edit.destination
      let before = ''
      let after = ''
      setMobileNativeChatDraftText(edit.destination, (current) => {
        before = current
        after = appendReturnedDraftText(current, text)
        return after
      })
      moveCountedNativeChatToken(edit.scopeKey, scope, { before, after })
    } else if (dirty) {
      edit.handBackText?.(text)
    }
    closeMobileNativeChatEditInputs(
      edit.scopeKey,
      edit.destination ?? undefined,
      kept.map(({ image }) => image),
      !dirty
    )
    if (dirty) {
      notice?.(translate('chat.queuedMessages.editInChatBox', 'Your edit is in the chat box.'))
    }
  } else {
    closeMobileNativeChatEditInputs(edit.scopeKey)
  }
}

export function serializeMobileQueuedEdit(
  edit: MobileQueuedEditDraft,
  imagesCapable = false,
  skillsCapable = false
) {
  const inputs = readMobileNativeChatDraftInputs(edit.scopeKey)
  return {
    text: nativeChatTextWithFileReferences(
      edit.text,
      inputs.files.flatMap(({ path }) => (path ? [{ path }] : []))
    ),
    ...(imagesCapable
      ? {
          images: inputs.images.map(
            (image) =>
              edit.kept.find((entry) => sameMobileQueuedEditImage(entry.image, image))?.block ?? {
                type: 'image-ref' as const,
                path: image.path
              }
          )
        }
      : {}),
    ...(skillsCapable ? { skills: pickedSkillsInText(edit.text, inputs.skills, ['$', '/']) } : {})
  }
}

export function removeMobileQueuedEditImage(edit: MobileQueuedEditDraft, id: string): void {
  const images = readMobileNativeChatDraftInputs(edit.scopeKey).images
  const kept = images.filter((image) => image.id !== id)
  edit.text = queuedEditTextForKeptImages(
    edit.text,
    images.map(({ id }) => id),
    kept.map(({ id }) => id)
  )
  updateMobileNativeChatDraftInputs(edit.scopeKey, (current) => ({
    ...current,
    images: kept
  }))
}

export function mobileQueuedEditSaveHeld(
  edit: MobileQueuedEditDraft,
  imagesCapable = false
): boolean {
  const inputs = readMobileNativeChatDraftInputs(edit.scopeKey)
  return (
    (inputs.pending ?? 0) > 0 ||
    inputs.files.some(({ path }) => path === null) ||
    (!imagesCapable &&
      JSON.stringify(inputs.images) !== JSON.stringify(edit.kept.map(({ image }) => image)))
  )
}

export function seedMobileQueuedEditInputs(
  scopeKey: string,
  body: AgentSessionQueuedMessage['body']
): void {
  updateMobileNativeChatDraftInputs(scopeKey, () => ({
    skills: body.skills ?? [],
    files: [],
    images: queuedEditKeptImages(body).map(({ id, block }) => mobileDraftImageOfBlock(id, block))
  }))
}

/** A sent image as a composer chip: the host path sends it, the URL (when any) previews it. */
export function mobileDraftImageOfBlock(
  id: string,
  block: QueuedMessageImageBlock
): MobileNativeChatDraftInputs['images'][number] {
  return { id, path: block.path ?? block.url ?? '', previewUri: block.url ?? block.path ?? '' }
}

// A handed-back edit takes the dictation in the composer it went back to.
export function insertMobileQueuedEditDictation(
  edit: MobileQueuedEditDraft,
  destination: MobileNativeChatDraftDestination,
  insert: (draft: string) => string
): boolean {
  if (!destination.active) {
    return false
  }
  if (destination.scope !== edit.scopeKey) {
    setMobileNativeChatDraftText(destination, insert)
  } else {
    edit.text = insert(edit.text)
  }
  return true
}

export type MobileStructuredQueuedEditArgs = {
  sessionKey: string
  sessionId: string | null
  client: RpcClient | null
  chatActive: boolean
  enabled: boolean
  imagesCapable?: boolean
  skillsCapable?: boolean
  composerScopeKey?: string | null
  messages: readonly AgentSessionQueuedMessage[] | null
  submissions?: readonly AgentJournalSubmission[]
  cards: readonly MobileQueuedMessageCard[]
  mutate: MobileStructuredAgentMutate
  /** The card's own Delete, which saving an emptied message runs. */
  remove: (messageId: string) => Promise<boolean>
  appendComposerText: MobileComposerWriter | undefined
  onQueuedEditNotice?: (text: string) => void
  onSendError: (text: string) => void
  onActionResolved?: () => void
}

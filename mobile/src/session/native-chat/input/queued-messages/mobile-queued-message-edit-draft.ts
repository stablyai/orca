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
import {
  codexPickedSkillText,
  pickedSkillsInText
} from '../../../../../../src/shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  queuedEditKeptImages,
  queuedEditStanding,
  queuedEditTextForKeptImages,
  type QueuedMessageImageBlock
} from '../../../../../../src/shared/native-chat/input/queued-messages/queued-message-edit'
import { appendReturnedDraftText } from '../../../../../../src/shared/native-chat/input/drafts/returned-draft-text'
import {
  setMobileNativeChatDraftText,
  type MobileComposerWriter
} from '../../composer/drafts/mobile-native-chat-draft-store'
import { persistWholeMobileNativeChatDraft } from '../../composer/drafts/mobile-native-chat-whole-draft-save'
import { requestStructuredAgentSessionMutation } from '../../agent-session/mobile-structured-agent-session-rpc'
import { createNonSecureContextUuid as createUuidV4 } from '#shared/identifiers/non-secure-context-uuid'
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
    fence: number | null
  }
  scopeKey: string
  destination: MobileNativeChatDraftDestination | null
  handBackText: ((text: string) => boolean) | undefined
  messageId: string
  body: AgentSessionQueuedMessage['body']
  text: string
  fingerprint: string
  deleteFingerprintCapable?: boolean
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

/** Only the person's own message to this agent, unchanged since the edit began, that this edit still holds. */
function replacesQueuedMessage(edit: MobileQueuedEditDraft): boolean {
  const { published, sessionId, messageId, fingerprint } = edit
  const card = published.cards.find((entry) => entry.messageId === messageId)
  // The chat box keeps neither who else wrote a message nor which other agent it was for.
  if (!card || card.from || card.itemOwner || card.typist || card.targetsOtherAgent) {
    return false
  }
  return (
    !edit.pendingClose &&
    !edit.uncertain &&
    !edit.attempt &&
    !edit.leaseLoss &&
    edit.kept.every(({ block }) => block.path !== undefined) &&
    !mobileQueuedEditSaveHeld(edit, true) &&
    queuedEditStanding(published, sessionId, messageId, fingerprint) === 'holds'
  )
}

/** Lets go of a message the chat box replaces, removing it first if the box is stored. */
async function endReplacedQueuedMessage(edit: MobileQueuedEditDraft, scope: string): Promise<void> {
  const { client, lease, sessionId, messageId, fingerprint, deleteFingerprintCapable, published } =
    edit
  const method = 'agentSession.queuedMessageDelete'
  const fields = {
    messageId,
    ...(deleteFingerprintCapable ? { expectedBodyFingerprint: fingerprint } : {})
  }
  const remove = () =>
    requestStructuredAgentSessionMutation({
      client,
      method,
      fingerprintMethod: method,
      sessionId,
      expectedRuntimeFence: published.fence,
      fields
    })
  // Stored first: the lease checks the message is unchanged right before it removes it.
  const stored = await persistWholeMobileNativeChatDraft(scope).catch(() => false)
  lease.end(stored ? remove : undefined)
}

/** Unsaved typing goes to the chat box and replaces its queued message there, or the agent would get both. */
export function closeMobileQueuedEditDraft(
  edit: MobileQueuedEditDraft,
  handBack: boolean,
  notice?: (text: string) => void
): void {
  if (edit.closed) {
    return
  }
  edit.closed = true
  const { destination } = edit
  if (!handBack || destination?.active === false) {
    edit.lease.end()
    closeMobileNativeChatEditInputs(edit.scopeKey)
    return
  }
  const inputs = readMobileNativeChatDraftInputs(edit.scopeKey)
  // An emptied edit has nothing to hand back.
  const attached = inputs.images.length + inputs.files.length + (inputs.pending ?? 0)
  const emptied = !edit.text.trim() && attached === 0
  const dirty =
    !emptied && (edit.uncertain || mobileQueuedEditValueKey(edit.text, inputs) !== edit.baseKey)
  const replaces = dirty && destination !== null && replacesQueuedMessage(edit)
  const stays = (image: MobileNativeChatDraftInputs['images'][number]): boolean =>
    !replaces && edit.kept.some((entry) => sameMobileQueuedEditImage(entry.image, image))
  const inBox = destination ? readMobileNativeChatDraftInputs(destination.scope).images : []
  const text = dirty
    ? queuedEditTextForKeptImages(
        edit.text,
        inputs.images.map(({ id }) => id),
        [...inBox, ...inputs.images.filter((image) => !stays(image))].map(({ id }) => id)
      )
    : ''
  if (dirty && destination) {
    setMobileNativeChatDraftText(destination, (before) => appendReturnedDraftText(before, text))
  } else if (dirty) {
    edit.handBackText?.(text)
  }
  closeMobileNativeChatEditInputs(
    edit.scopeKey,
    destination ?? undefined,
    inputs.images.filter(stays),
    !dirty
  )
  if (replaces) {
    void endReplacedQueuedMessage(edit, destination.scope)
  } else {
    edit.lease.end()
  }
  if (dirty) {
    notice?.(translate('chat.queuedMessages.editInChatBox', 'Your edit is in the chat box.'))
  }
}

export function serializeMobileQueuedEdit(
  edit: MobileQueuedEditDraft,
  imagesCapable = false,
  skillsCapable = false,
  chatAgent?: string
) {
  const inputs = readMobileNativeChatDraftInputs(edit.scopeKey)
  return {
    text: nativeChatTextWithFileReferences(
      chatAgent === 'codex' ? codexPickedSkillText(edit.text, inputs.skills) : edit.text,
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
    // Ids of their own: the chat box may take the pictures of more than one edited message.
    images: queuedEditKeptImages(body).map(({ block }) =>
      mobileDraftImageOfBlock(createUuidV4(), block)
    )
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
  chatAgent?: string
  deleteFingerprintCapable?: boolean
  composerScopeKey?: string | null
  messages: readonly AgentSessionQueuedMessage[] | null
  submissions?: readonly AgentJournalSubmission[]
  /** What the host expects with a change to this session. */
  fence: number | null
  cards: readonly MobileQueuedMessageCard[]
  mutate: MobileStructuredAgentMutate
  /** The card's own Delete, which saving an emptied message runs. */
  remove: (messageId: string) => Promise<boolean>
  appendComposerText: MobileComposerWriter | undefined
  onQueuedEditNotice?: (text: string) => void
  onSendError: (text: string) => void
  onActionResolved?: () => void
}

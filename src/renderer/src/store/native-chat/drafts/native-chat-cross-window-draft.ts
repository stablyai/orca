import type { OwnershipWorktreeCreationComposerDraft } from '#shared/window-ownership/window-ownership-contracts'
import { promptTextContent } from './native-chat-prompt-document-text'
import { seedPromptFileReferences } from '@/lib/agent-session/messaging/structured-delivery/structured-agent-session-message-hand-back'
import { pickedAudioFiles } from './native-chat-audio-references'
import type { NativeChatComposerDraftOwner } from './native-chat-composer-draft-storage'
import {
  appendToNativeChatComposerDraft,
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from './native-chat-composer-draft-store'
import { reconcileNativeChatStagedDraft } from './native-chat-draft-attachment-staging'

function transferableDraft(scope: string) {
  const raw = readNativeChatComposerDraft(scope)
  const hasPasted = Boolean(raw.pastedTextFiles && Object.keys(raw.pastedTextFiles).length > 0)
  return raw.text || raw.images.length || hasPasted ? { raw, hasPasted } : undefined
}

export function snapshotCrossWindowComposerDraft(
  sourceScope: string
): OwnershipWorktreeCreationComposerDraft | undefined {
  const draft = transferableDraft(sourceScope)
  if (!draft) {
    return undefined
  }
  const { raw, hasPasted } = draft
  const { picked } = pickedAudioFiles(raw.document, raw.text)
  return {
    text: raw.text,
    ...(picked.length ? { pickedAudio: picked } : {}),
    ...(hasPasted ? { pastedTextFiles: { ...raw.pastedTextFiles } } : {}),
    ...(raw.images.length > 0
      ? {
          images: raw.images.map(({ id, path, connectionId, unavailableName }) => ({
            id,
            path,
            ...(connectionId ? { connectionId } : {}),
            ...(unavailableName !== undefined ? { unavailableName } : {})
          }))
        }
      : {})
  }
}

export function applyCrossWindowComposerDraft(
  scope: string,
  draft: OwnershipWorktreeCreationComposerDraft | undefined,
  owner: NativeChatComposerDraftOwner | undefined,
  reconcileStaged: boolean
): void {
  if (draft) {
    const { text, images = [], pickedAudio, pastedTextFiles } = draft
    const document = pickedAudio?.length
      ? seedPromptFileReferences(promptTextContent(text), pickedAudio)
      : undefined
    if (transferableDraft(scope)) {
      appendToNativeChatComposerDraft(
        scope,
        {
          text,
          images,
          ...(document ? { document } : {}),
          ...(pastedTextFiles ? { pastedTextFiles } : {})
        },
        owner
      )
    } else {
      updateNativeChatComposerDraft(
        scope,
        {
          text,
          images,
          document,
          pastedTextFiles: pastedTextFiles ?? {},
          ...(owner ? { owner } : {})
        },
        'immediate'
      )
    }
  }
  if (reconcileStaged) {
    reconcileNativeChatStagedDraft(scope, readNativeChatComposerDraft(scope))
  }
}

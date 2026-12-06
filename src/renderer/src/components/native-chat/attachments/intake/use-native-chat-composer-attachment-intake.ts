import { useCallback, type Dispatch, type RefObject, type SetStateAction } from 'react'
import { useNativeChatComposerAttachments } from '../chips/use-native-chat-composer-attachments'
import { useNativeChatFileDrops } from './use-native-chat-file-drops'
import type { NativeChatComposerInput } from '../../composer/editor/native-chat-composer-input'
import type { NativeChatStructuredComposerTransport } from '../../composer/submit/native-chat-structured-composer-transport'

/** What the message box takes in from outside: image chips, drops, and the remote-host gate. */
export function useNativeChatComposerAttachmentIntake({
  paneKey,
  draftScopeKey,
  terminalTabId,
  targetPtyId,
  structuredTransport,
  caret,
  disabled,
  isComposing,
  textareaRef,
  setDraft,
  setCaret,
  setNotice
}: {
  paneKey: string
  draftScopeKey: string
  terminalTabId: string
  targetPtyId: string | null
  structuredTransport?: NativeChatStructuredComposerTransport
  caret: number
  disabled: boolean
  isComposing: () => boolean
  textareaRef: RefObject<NativeChatComposerInput | null>
  setDraft: Dispatch<SetStateAction<string>>
  setCaret: Dispatch<SetStateAction<number>>
  setNotice: (text: string | null, errorText?: string) => void
}): {
  attachments: ReturnType<typeof useNativeChatComposerAttachments>
  fileDrops: ReturnType<typeof useNativeChatFileDrops>
  attachDisabled: boolean
  resolveTarget: () => { ptyId: string } | null
  /** Which composer owns the drops and pastes this intake resolved. */
  targetKey: string
  imageAttachments: ReturnType<typeof useNativeChatComposerAttachments>['imageAttachments']
  clearImageAttachments: ReturnType<
    typeof useNativeChatComposerAttachments
  >['clearImageAttachments']
} {
  const resolveTarget = useCallback(
    () => (targetPtyId ? { ptyId: targetPtyId } : null),
    [targetPtyId]
  )
  const attachments = useNativeChatComposerAttachments({
    attachmentScopeKey: draftScopeKey,
    allowWithoutTarget: Boolean(structuredTransport),
    acceptsImages: structuredTransport?.acceptsImages !== false,
    imageReferences: Boolean(structuredTransport),
    caret,
    disabled,
    isComposing,
    resolveTarget,
    textareaRef,
    setCaret,
    setDraft,
    setNotice
  })
  const fileDrops = useNativeChatFileDrops({
    paneKey,
    draftScopeKey,
    targetPtyId,
    structuredTransport,
    terminalTabId,
    structuredWorktreeId: structuredTransport?.worktreeId,
    structuredSession: structuredTransport,
    disabled,
    attachResolvedPaths: attachments.attachResolvedPaths,
    pendingChips: attachments.pendingChips,
    setNotice
  })
  return {
    attachments,
    fileDrops,
    resolveTarget,
    targetKey: JSON.stringify([
      paneKey,
      targetPtyId,
      structuredTransport?.sessionId,
      structuredTransport?.worktreeId,
      structuredTransport?.runtimeEnvironmentId
    ]),
    imageAttachments: attachments.imageAttachments,
    clearImageAttachments: attachments.clearImageAttachments,
    attachDisabled:
      disabled ||
      (structuredTransport?.runtime === 'remote' && structuredTransport.sessionPending === true)
  }
}

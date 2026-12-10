import type { Dispatch, RefObject, SetStateAction } from 'react'
import type { AgentType } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import type { NativeChatStructuredComposerTransport } from '../submit/native-chat-structured-composer-transport'
import type { NativeChatComposerHandle } from '../native-chat-composer-types'
import type { NativeChatComposerInput } from '../editor/native-chat-composer-input'
import { useNativeChatComposerAttachments } from '../../attachments/chips/use-native-chat-composer-attachments'
import { useNativeChatFileDrops } from '../../attachments/intake/use-native-chat-file-drops'
import { useNativeChatComposerHandle } from '../editor/use-native-chat-composer-handle'

export function useNativeChatComposerAttachmentWiring(args: {
  paneKey: string
  draftScopeKey: string
  targetPtyId: string | null
  terminalTabId: string
  agent: AgentType
  structuredTransport: NativeChatStructuredComposerTransport | undefined
  caret: number
  disabled: boolean
  isComposing: () => boolean
  resolveTarget: () => { ptyId: string } | null
  textareaRef: RefObject<NativeChatComposerInput | null>
  localHandle: RefObject<NativeChatComposerHandle | null>
  setCaret: Dispatch<SetStateAction<number>>
  setDraft: Dispatch<SetStateAction<string>>
  setActiveSuggestion: Dispatch<SetStateAction<number>>
  setNotice: (notice: string | null, errorText?: string) => void
  sendPty: (payload: { text: string; imagePaths?: string[] }) => boolean
}) {
  const {
    paneKey,
    draftScopeKey,
    targetPtyId,
    terminalTabId,
    agent,
    structuredTransport,
    caret,
    disabled,
    isComposing,
    resolveTarget,
    textareaRef,
    localHandle,
    setCaret,
    setDraft,
    setActiveSuggestion,
    setNotice,
    sendPty
  } = args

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

  const handlePasteEvent = useNativeChatComposerHandle(localHandle, {
    resend: (text, imagePaths) => !structuredTransport && sendPty({ text, imagePaths }),
    attachmentScopeKey: draftScopeKey,
    textareaRef,
    isComposing,
    caret,
    setDraft,
    setCaret,
    setActiveSuggestion,
    targetKey: JSON.stringify([
      paneKey,
      targetPtyId,
      structuredTransport?.sessionId,
      structuredTransport?.worktreeId,
      structuredTransport?.runtimeEnvironmentId
    ]),
    agent,
    disabled,
    resolveAttachmentOwner: fileDrops.resolveAttachmentOwner,
    attachCopiedFiles: fileDrops.attachExternalPaths,
    captureCopiedFiles: fileDrops.captureCopiedFiles,
    captureExternalPaths: fileDrops.captureExternalPaths,
    beginPendingImageAttachment: attachments.beginPendingImageAttachment,
    // Settles into the scope cache, which outlives a composer a prompt card unmounted.
    resolvePendingImageAttachment: attachments.pendingChips.resolve,
    revealPendingImageAttachment: attachments.revealPendingImageAttachment,
    dropPendingImageAttachment: attachments.dropPendingImageAttachment,
    pastedTextEditor: structuredTransport ? attachments.scopeEditor : null,
    setNotice
  })

  return { attachments, fileDrops, handlePasteEvent }
}

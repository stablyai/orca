import { useCallback, useState } from 'react'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import {
  botDraftImagesPicking,
  useBotDraftImages
} from '../../../../bots/core/use-bot-draft-images'
import { MobileNativeChatComposerAttachments } from '../../composer/attachments/MobileNativeChatComposerAttachments'
import { MobileNativeChatAskAttachButton } from './MobileNativeChatAskAttachButton'
import { AGENT_SESSION_QUESTION_ANSWER_MAX_ATTACHMENTS } from '../../../../../../src/shared/agent-session/requests/prompts/agent-session-question-answer'
import { AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT } from '../../../../../../src/shared/agent-session/agent-session-attachments'
import { mobileNativeChatAskFilesKey } from './mobile-native-chat-ask-file-scopes'
import { useMobileNativeChatFileAttachments } from '../../composer/attachments/use-mobile-native-chat-file-attachments'
import {
  closeMobileNativeChatEditInputs,
  mobileNativeChatDraftInputScopes,
  readMobileNativeChatDraftInputs,
  useMobileNativeChatDraftInputs
} from '../../composer/drafts/mobile-native-chat-draft-inputs'

export type MobileNativeChatAskAttachTo = {
  client: RpcClient
  sessionId: string
  /** The prompt occurrence, so each question's files stay with it while the card is folded. */
  scope: string
  /** Each question's identity, where the prompt can drop one while the card is open. */
  questionKeys?: readonly string[]
  /** The answer goes where only images can. */
  photosOnly?: boolean
}

const NO_SCOPE = 'question-files:none'
const KEEP_TEXT = (): void => {}

/** A sent, cancelled or settled question retires its steps' drafts; a late upload lands nowhere. */
export function retireMobileNativeChatAskFiles(
  attachTo: Pick<MobileNativeChatAskAttachTo, 'scope' | 'questionKeys'>,
  questionCount: number
): void {
  const held = new Set(mobileNativeChatDraftInputScopes())
  for (let at = 0; at < questionCount; at += 1) {
    const key = draftKey(attachTo, at)
    if (held.has(key) || botDraftImagesPicking(key)) {
      closeMobileNativeChatEditInputs(key)
    }
  }
}

function draftKey(
  attachTo: Pick<MobileNativeChatAskAttachTo, 'scope' | 'questionKeys'> | null,
  question: number
): string {
  return attachTo
    ? mobileNativeChatAskFilesKey(attachTo.scope, attachTo.questionKeys?.[question] ?? question)
    : NO_SCOPE
}

/** The step on screen's photos and files, uploaded as the composer's are, with its two controls. */
export function useMobileNativeChatAskAttachments(
  attachTo: MobileNativeChatAskAttachTo | null,
  question: number,
  questionCount: number
) {
  const [notice, setNotice] = useState<string | null>(null)
  const key = draftKey(attachTo, question)
  // Photos alone go in one comment; adding them past its limit says so.
  const max = attachTo?.photosOnly
    ? AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT
    : AGENT_SESSION_QUESTION_ANSWER_MAX_ATTACHMENTS
  // Photos and files share one answer's allowance, counted before each read.
  const admits = useCallback(() => {
    const held = readMobileNativeChatDraftInputs(key)
    return held.images.length + held.files.length < AGENT_SESSION_QUESTION_ANSWER_MAX_ATTACHMENTS
  }, [key])
  const photos = useBotDraftImages({
    client: attachTo?.client ?? null,
    draftKey: key,
    sessionId: attachTo?.sessionId ?? null,
    editText: KEEP_TEXT,
    showToast: setNotice,
    markersInText: false,
    admits: attachTo?.photosOnly ? undefined : admits
  })
  const files = useMobileNativeChatFileAttachments({
    client: attachTo?.client ?? null,
    sessionId: attachTo?.sessionId ?? null,
    scopeKey: attachTo ? key : null,
    enabled: attachTo !== null && !attachTo.photosOnly,
    showToast: setNotice,
    admits
  })
  const filesPicking = useMobileNativeChatDraftInputs(attachTo ? key : null, 'pending') ?? 0
  const pathsFor = useCallback(
    (at: number): string[] => {
      const held = readMobileNativeChatDraftInputs(draftKey(attachTo, at))
      return [...held.images, ...held.files].flatMap(({ path }) => (path ? [path] : []))
    },
    [attachTo]
  )
  // Every step's files, not only the one on screen: a step left mid-upload holds the answer too.
  const uploadingAnywhere = useCallback((): boolean => {
    for (let at = 0; at < questionCount; at += 1) {
      const held = readMobileNativeChatDraftInputs(draftKey(attachTo, at))
      if (
        (held.pending ?? 0) > 0 ||
        botDraftImagesPicking(draftKey(attachTo, at)) ||
        [...held.images, ...held.files].some(({ path }) => !path)
      ) {
        return true
      }
    }
    return false
  }, [attachTo, questionCount])
  const clear = useCallback(
    () => attachTo && retireMobileNativeChatAskFiles(attachTo, questionCount),
    [attachTo, questionCount]
  )
  if (!attachTo) {
    return null
  }
  const uploading = photos.uploading || files.files.some((file) => !file.path) || filesPicking > 0
  const attachPhotos = (): void => {
    setNotice(null)
    void photos.attach()
  }
  const attachFiles = (): void => {
    setNotice(null)
    void files.attachFiles()
  }
  return {
    /** The step on screen's. */
    photoCount: photos.images.length,
    uploading,
    pathsFor,
    uploadingAnywhere,
    clear,
    notice,
    button: (disabled: boolean) => (
      <MobileNativeChatAskAttachButton
        onPhotos={attachPhotos}
        onFiles={attachTo.photosOnly ? undefined : attachFiles}
        uploading={uploading}
        disabled={disabled || photos.images.length + files.files.length >= max}
      />
    ),
    strip: (disabled: boolean) => (
      <MobileNativeChatComposerAttachments
        images={photos.images}
        files={files.files}
        onRemoveImage={disabled ? undefined : photos.remove}
        onRemoveFile={disabled ? undefined : (id) => files.removeFiles([id])}
      />
    )
  }
}

export type MobileNativeChatAskFiles = NonNullable<
  ReturnType<typeof useMobileNativeChatAskAttachments>
>

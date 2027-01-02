import { useCallback, useSyncExternalStore } from 'react'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import {
  botDraftImagesPicking,
  useBotDraftImages
} from '../../../../bots/core/use-bot-draft-images'
import { MobileNativeChatComposerAttachments } from '../../composer/attachments/MobileNativeChatComposerAttachments'
import { MobileNativeChatAskAttachButton } from './MobileNativeChatAskAttachButton'
import { AGENT_SESSION_QUESTION_ANSWER_MAX_ATTACHMENTS } from '../../../../../../src/shared/agent-session/requests/prompts/agent-session-question-answer'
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
}

const NO_SCOPE = 'question-files:none'
const KEEP_TEXT = (): void => {}

// Upload failures by step, so a card remounted into the drawer or the chat still shows one.
const notices = new Map<string, string>()
const NOTICE_LIMIT = 50
const noticeListeners = new Set<() => void>()

function setStepNotice(key: string, message: string | null): void {
  notices.delete(key)
  if (message !== null) {
    notices.set(key, message)
    if (notices.size > NOTICE_LIMIT) {
      notices.delete(notices.keys().next().value ?? '')
    }
  }
  for (const listener of noticeListeners) {
    listener()
  }
}

function subscribeNotices(listener: () => void): () => void {
  noticeListeners.add(listener)
  return () => noticeListeners.delete(listener)
}

/** A sent, cancelled or settled question retires its steps' drafts; a late upload lands nowhere. */
export function retireMobileNativeChatAskFiles(
  attachTo: Pick<MobileNativeChatAskAttachTo, 'sessionId' | 'scope'>,
  questionCount: number
): void {
  const held = new Set(mobileNativeChatDraftInputScopes())
  for (let at = 0; at < questionCount; at += 1) {
    const key = draftKey(attachTo, at)
    if (held.has(key) || botDraftImagesPicking(key)) {
      closeMobileNativeChatEditInputs(key)
    }
    if (notices.has(key)) {
      setStepNotice(key, null)
    }
  }
}

function draftKey(
  attachTo: Pick<MobileNativeChatAskAttachTo, 'sessionId' | 'scope'> | null,
  question: number
): string {
  return attachTo ? `question-files:${attachTo.sessionId}:${attachTo.scope}:${question}` : NO_SCOPE
}

/** The step on screen's photos and files, uploaded as the composer's are, with its two controls. */
export function useMobileNativeChatAskAttachments(
  attachTo: MobileNativeChatAskAttachTo | null,
  question: number,
  questionCount: number
) {
  const key = draftKey(attachTo, question)
  const notice = useSyncExternalStore(subscribeNotices, () => notices.get(key) ?? null)
  const setNotice = useCallback((message: string | null) => setStepNotice(key, message), [key])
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
    admits
  })
  const files = useMobileNativeChatFileAttachments({
    client: attachTo?.client ?? null,
    sessionId: attachTo?.sessionId ?? null,
    scopeKey: attachTo ? key : null,
    enabled: attachTo !== null,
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
    uploading,
    pathsFor,
    uploadingAnywhere,
    clear,
    notice,
    button: (disabled: boolean) => (
      <MobileNativeChatAskAttachButton
        onPhotos={attachPhotos}
        onFiles={attachFiles}
        uploading={uploading}
        disabled={
          disabled ||
          photos.images.length + files.files.length >= AGENT_SESSION_QUESTION_ANSWER_MAX_ATTACHMENTS
        }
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

import { useCallback, useState } from 'react'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import { useBotDraftImages } from '../../../../bots/use-bot-draft-images'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { AGENT_SESSION_QUESTION_ANSWER_MAX_ATTACHMENTS } from '../../../../../../src/shared/agent-session/requests/prompts/agent-session-question-answer'
import { useMobileNativeChatFileAttachments } from '../../composer/attachments/use-mobile-native-chat-file-attachments'
import {
  closeMobileNativeChatEditInputs,
  readMobileNativeChatDraftInputs,
  useMobileNativeChatDraftInputs
} from '../../composer/drafts/mobile-native-chat-draft-inputs'

/** The chat a structured question's files upload to, once its host takes them on an answer. */
export type MobileNativeChatAskAttachTo = {
  client: RpcClient
  sessionId: string
  /** The prompt occurrence, so each question's files stay with it while the card is folded. */
  scope: string
}

const NO_SCOPE = 'question-files:none'
const KEEP_TEXT = (): void => {}

function draftKey(attachTo: MobileNativeChatAskAttachTo | null, question: number): string {
  return attachTo ? `question-files:${attachTo.sessionId}:${attachTo.scope}:${question}` : NO_SCOPE
}

/** Photos and files on the question on screen, uploaded to the chat's host as the composer's are. */
export function useMobileNativeChatAskAttachments(
  attachTo: MobileNativeChatAskAttachTo | null,
  question: number,
  questionCount: number
) {
  const t = useMobileTranslation()
  const [notice, setNotice] = useState<string | null>(null)
  const key = draftKey(attachTo, question)
  const photos = useBotDraftImages({
    client: attachTo?.client ?? null,
    draftKey: key,
    sessionId: attachTo?.sessionId ?? null,
    editText: KEEP_TEXT,
    showToast: setNotice,
    markersInText: false
  })
  const files = useMobileNativeChatFileAttachments({
    client: attachTo?.client ?? null,
    sessionId: attachTo?.sessionId ?? null,
    scopeKey: attachTo ? key : null,
    enabled: attachTo !== null,
    showToast: setNotice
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
      if ((held.pending ?? 0) > 0 || [...held.images, ...held.files].some(({ path }) => !path)) {
        return true
      }
    }
    return false
  }, [attachTo, questionCount])
  // A pick can bring more files than an answer takes; the answer waits until some are removed.
  const refuseOverLimit = useCallback((): boolean => {
    for (let at = 0; at < questionCount; at += 1) {
      if (pathsFor(at).length > AGENT_SESSION_QUESTION_ANSWER_MAX_ATTACHMENTS) {
        setNotice(
          t('chat.ask.tooManyFiles', 'An answer takes up to {{count}} files. Remove some.', {
            count: AGENT_SESSION_QUESTION_ANSWER_MAX_ATTACHMENTS
          })
        )
        return true
      }
    }
    return false
  }, [pathsFor, questionCount, t])
  // A sent or cancelled answer retires its steps' drafts; a late upload lands nowhere.
  const clear = useCallback(() => {
    for (let at = 0; at < questionCount; at += 1) {
      closeMobileNativeChatEditInputs(draftKey(attachTo, at))
    }
  }, [attachTo, questionCount])
  if (!attachTo) {
    return null
  }
  return {
    images: photos.images,
    files: files.files,
    uploading: photos.uploading || files.files.some((file) => !file.path) || filesPicking > 0,
    attachPhotos: () => {
      setNotice(null)
      void photos.attach()
    },
    attachFiles: () => {
      setNotice(null)
      void files.attachFiles()
    },
    removeImage: photos.remove,
    removeFile: (id: string) => files.removeFiles([id]),
    pathsFor,
    uploadingAnywhere,
    refuseOverLimit,
    clear,
    notice
  }
}

export type MobileNativeChatAskFiles = NonNullable<
  ReturnType<typeof useMobileNativeChatAskAttachments>
>

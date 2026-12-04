import { useCallback, useState } from 'react'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import { useBotDraftImages } from '../../../../bots/use-bot-draft-images'
import { useMobileNativeChatFileAttachments } from '../../composer/attachments/use-mobile-native-chat-file-attachments'
import {
  readMobileNativeChatDraftInputs,
  updateMobileNativeChatDraftInputs,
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
  // A sent answer leaves no files behind for its card's next appearance.
  const clear = useCallback(() => {
    for (let at = 0; at < questionCount; at += 1) {
      updateMobileNativeChatDraftInputs(draftKey(attachTo, at), (held) => ({
        ...held,
        images: [],
        files: []
      }))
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
    clear,
    notice
  }
}

export type MobileNativeChatAskFiles = NonNullable<
  ReturnType<typeof useMobileNativeChatAskAttachments>
>

import { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import {
  botDraftImagesPicking,
  subscribeBotDraftImagesPicking,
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
  subscribeMobileNativeChatDraftInputs,
  useMobileNativeChatDraftInputs
} from '../../composer/drafts/mobile-native-chat-draft-inputs'

export type MobileNativeChatAskAttachTo = {
  /** Null while the host takes none: what is attached stays, and holds Send until removed. */
  client: RpcClient | null
  sessionId: string | null
  /** The prompt occurrence, so each question's files stay with it while the card is folded. */
  scope: string
  /** Each question's identity, where the prompt can drop one while the card is open. */
  questionKeys?: readonly string[]
  /** The answer goes where only images can. */
  photosOnly?: boolean
  onAttach?: () => void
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

type HeldFiles = { count: number; uploading: boolean }

function heldFiles(key: string): HeldFiles {
  const { images, files, pending = 0 } = readMobileNativeChatDraftInputs(key)
  const held = [...images, ...files]
  return {
    count: held.length,
    uploading: pending > 0 || botDraftImagesPicking(key) || held.some(({ path }) => !path)
  }
}

/** The step on screen's photos and files, uploaded as the composer's are, with its two controls. */
export function useMobileNativeChatAskAttachments(
  attachTo: MobileNativeChatAskAttachTo | null,
  question: number,
  questionCount: number
) {
  const key = draftKey(attachTo, question)
  const shownKey = useRef(key)
  useLayoutEffect(() => {
    shownKey.current = key
  }, [key])
  // Kept with its question; one that comes after the user moved on shows on every step, or the photo is lost unseen.
  const [notice, setNotice] = useState<{ key: string; text: string; late: boolean } | null>(null)
  const showNotice = (text: string): void =>
    setNotice({ key, text, late: shownKey.current !== key })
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
    showToast: showNotice,
    markersInText: false,
    admits: attachTo?.photosOnly ? undefined : admits
  })
  const files = useMobileNativeChatFileAttachments({
    client: attachTo?.client ?? null,
    sessionId: attachTo?.sessionId ?? null,
    scopeKey: attachTo ? key : null,
    enabled: attachTo !== null && !attachTo.photosOnly,
    showToast: showNotice,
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
  const steps = JSON.stringify(
    attachTo ? Array.from({ length: questionCount }, (_, at) => draftKey(attachTo, at)) : []
  )
  const watchSteps = useCallback(
    (listener: () => void) => {
      const keys: string[] = JSON.parse(steps)
      const stops = keys.flatMap((step) => [
        subscribeMobileNativeChatDraftInputs(step, listener),
        subscribeBotDraftImagesPicking(step, listener)
      ])
      return () => stops.forEach((stop) => stop())
    },
    [steps]
  )
  const readSteps = (): HeldFiles[] => {
    const keys: string[] = JSON.parse(steps)
    return keys.map(heldFiles)
  }
  const held: HeldFiles[] = JSON.parse(
    useSyncExternalStore(watchSteps, () => JSON.stringify(readSteps()))
  )
  const holds = (files: HeldFiles[]): boolean =>
    files.some(({ count, uploading }) => uploading || (count > 0 && !attachTo?.client))
  const clear = useCallback(
    () => attachTo && retireMobileNativeChatAskFiles(attachTo, questionCount),
    [attachTo, questionCount]
  )
  if (!attachTo) {
    return null
  }
  const stepKeys: string[] = JSON.parse(steps)
  const noticeStep = notice ? stepKeys.indexOf(notice.key) : -1
  const uploading = photos.uploading || files.files.some((file) => !file.path) || filesPicking > 0
  const attachPhotos = (): void => {
    setNotice(null)
    attachTo.onAttach?.()
    void photos.attach()
  }
  const attachFiles = (): void => {
    setNotice(null)
    void files.attachFiles()
  }
  const removing =
    (remove: (id: string) => void) =>
    (id: string): void => {
      setNotice(null)
      remove(id)
    }
  return {
    uploading,
    pathsFor,
    /** On every step; `holdsSend` as rendered, `holdsSendNow` for a tap before the next render. */
    count: held.reduce((sum, { count }) => sum + count, 0),
    holdsSend: holds(held),
    holdsSendNow: () => holds(readSteps()),
    clear,
    /** `step` is set when it is about a question other than the one on screen. */
    notice:
      notice?.key === key
        ? { text: notice.text }
        : notice?.late && noticeStep !== -1
          ? { text: notice.text, step: noticeStep }
          : null,
    button: (disabled: boolean) =>
      attachTo.client && (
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
        onRemoveImage={disabled ? undefined : removing(photos.remove)}
        onRemoveFile={disabled ? undefined : removing((id) => files.removeFiles([id]))}
      />
    )
  }
}

export type MobileNativeChatAskFiles = NonNullable<
  ReturnType<typeof useMobileNativeChatAskAttachments>
>

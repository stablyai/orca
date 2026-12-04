import { useCallback, useLayoutEffect, useMemo, useRef, type ClipboardEvent } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { basename } from '@/lib/path'
import { AGENT_SESSION_QUESTION_ANSWER_MAX_ATTACHMENTS } from '../../../../../shared/agent-session/requests/prompts/agent-session-question-answer'
import { clipboardEventImageFile } from '../../../../../shared/native-chat/input/composer/native-chat-clipboard-event'
import {
  KEPT_PROMPT_VIEWS,
  useNativeChatViewState
} from '../pane/ownership/native-chat-view-memory'
import { useNativeChatFileDrops } from '../attachments/intake/use-native-chat-file-drops'
import type { NativeChatPendingAttachmentChips } from '../attachments/intake/native-chat-session-attachment-drop'
import type { NativeChatResolvedPathOptions } from '../attachments/uploads/native-chat-resolved-path-ownership'
import { saveNativeChatClipboardImage } from '../paste/native-chat-clipboard-image-save'
import {
  clipboardEventCopiedFilePaths,
  clipboardEventPastedText,
  readClipboardPasteText
} from '../paste/native-chat-clipboard-payload'
import { NATIVE_CHAT_CONTEXT_PASTE_MAX_BYTES } from '../paste/native-chat-context-paste-limit'

/** One file on a question's answer; `path` is null while it uploads to the chat's host. */
export type NativeChatQuestionAttachment = {
  id: string
  question: number
  name: string
  path: string | null
}

/** Where the card's files go: the chat behind it, as its composer would send them. */
export type NativeChatQuestionAttachTo = {
  paneKey: string
  tabId: string
  worktreeId?: string
  sessionId: string
  runtimeEnvironmentId: string | null
}

export type NativeChatQuestionAttachments = {
  list: (question: number) => NativeChatQuestionAttachment[]
  /** A file is still uploading; the answer waits for it. */
  pending: boolean
  pick: () => void
  paste: (event: ClipboardEvent) => void
  remove: (id: string) => void
  /** The question on screen, which new files join when it takes a typed answer. */
  setQuestion: (question: number, takesFiles: boolean) => void
  hostEnvironmentId?: string
}

function tooManyNotice(): string {
  return translate(
    'components.native-chat.question.tooManyAttachments',
    'An answer takes up to {{count}} files.',
    { count: AGENT_SESSION_QUESTION_ANSWER_MAX_ATTACHMENTS }
  )
}

function pastedImageName(): string {
  return translate('components.native-chat.composer.pastedImageLabel', 'Pasted image')
}

const notify = (notice: string | null): void => {
  if (notice) {
    toast.error(notice)
  }
}

/** Files on each question of a card, taken in by the composer's own intake (picker, drop, paste)
 *  and uploaded where the chat runs; kept with the prompt's view so a released tab keeps them. */
export function useNativeChatQuestionAttachments({
  memoryKey,
  attachTo,
  disabled
}: {
  memoryKey?: string
  attachTo: NativeChatQuestionAttachTo
  disabled: boolean
}): NativeChatQuestionAttachments {
  const [items, setItems] = useNativeChatViewState<NativeChatQuestionAttachment[]>(
    memoryKey === undefined ? undefined : `question-attachments:${memoryKey}`,
    [],
    KEPT_PROMPT_VIEWS
  )
  const itemsRef = useRef(items)
  const questionRef = useRef({ at: 0, takesFiles: false })
  useLayoutEffect(() => {
    itemsRef.current = items
  }, [items])

  const update = useCallback(
    (id: string, path: string | null): boolean => {
      if (!itemsRef.current.some((item) => item.id === id)) {
        return false
      }
      setItems((current) =>
        path === null
          ? current.filter((item) => item.id !== id)
          : current.map((item) => (item.id === id ? { ...item, path } : item))
      )
      itemsRef.current =
        path === null
          ? itemsRef.current.filter((item) => item.id !== id)
          : itemsRef.current.map((item) => (item.id === id ? { ...item, path } : item))
      return true
    },
    [setItems]
  )

  const begin = useCallback(
    (name: string, path: string | null = null): string | null => {
      const { at, takesFiles } = questionRef.current
      if (!takesFiles) {
        notify(
          translate(
            'components.native-chat.question.noAttachments',
            'This question takes a choice only, so files cannot go with it.'
          )
        )
        return null
      }
      if (
        itemsRef.current.filter((item) => item.question === at).length >=
        AGENT_SESSION_QUESTION_ANSWER_MAX_ATTACHMENTS
      ) {
        notify(tooManyNotice())
        return null
      }
      const item = { id: createNonSecureContextUuid(), question: at, name, path }
      itemsRef.current = [...itemsRef.current, item]
      setItems((current) => [...current, item])
      return item.id
    },
    [setItems]
  )

  const pendingChips = useMemo<NativeChatPendingAttachmentChips>(
    () => ({
      begin: (_previewUrl, pendingName) => begin(pendingName ?? pastedImageName()),
      resolve: (id, path) => update(id, path),
      drop: (id) => update(id, null),
      attachReferences: (references) =>
        references.map(({ id, path }) => update(id, path)).some(Boolean)
    }),
    [begin, update]
  )

  // Local files skip the upload: the intake hands their paths here, through its chips when it has them.
  const attachResolvedPaths = useCallback(
    (paths: string[], _connectionId?: string | null, options?: NativeChatResolvedPathOptions) => {
      if (options?.operation) {
        options.operation.apply(null)
        return
      }
      for (const path of paths) {
        begin(basename(path), path)
      }
    },
    [begin]
  )

  const structuredSession = useMemo(
    () => ({ sessionId: attachTo.sessionId, runtimeEnvironmentId: attachTo.runtimeEnvironmentId }),
    [attachTo.sessionId, attachTo.runtimeEnvironmentId]
  )
  const drops = useNativeChatFileDrops({
    paneKey: attachTo.paneKey,
    terminalTabId: attachTo.tabId,
    targetPtyId: null,
    structuredWorktreeId: attachTo.worktreeId,
    structuredSession,
    disabled,
    attachResolvedPaths,
    pendingChips,
    setNotice: notify
  })

  const { captureExternalPaths, resolveAttachmentOwner } = drops
  // Copied files and a lone picture attach; any text pastes into the field as typed.
  const paste = useCallback(
    (event: ClipboardEvent): void => {
      if (disabled) {
        return
      }
      const copied = clipboardEventCopiedFilePaths(event)
      if (copied.length > 0) {
        event.preventDefault()
        void captureExternalPaths()(copied)
        return
      }
      const image = clipboardEventImageFile(event)
      if (!image || clipboardEventPastedText(event, true)) {
        return
      }
      event.preventDefault()
      const attachFiles = captureExternalPaths()
      const owner = resolveAttachmentOwner()
      void (async () => {
        // A file copied in Finder pastes as its icon; the native clipboard names the file itself.
        const read = await readClipboardPasteText(NATIVE_CHAT_CONTEXT_PASTE_MAX_BYTES).catch(
          () => null
        )
        if (read && read.copiedFilePaths.length > 0) {
          await attachFiles(read.copiedFilePaths)
          return
        }
        const id = begin(pastedImageName())
        if (!id) {
          return
        }
        const saved = await saveNativeChatClipboardImage(owner, {
          setNotice: notify,
          eventImage: image
        })
        update(id, saved.status === 'saved' ? saved.tempPath : null)
      })()
    },
    [begin, captureExternalPaths, disabled, resolveAttachmentOwner, update]
  )

  const list = useCallback((at: number) => items.filter((item) => item.question === at), [items])
  return {
    list,
    pending: items.some((item) => item.path === null),
    pick: drops.pickAttachments,
    paste,
    remove: (id) => void update(id, null),
    setQuestion: (at, takesFiles) => {
      questionRef.current = { at, takesFiles }
    },
    hostEnvironmentId: attachTo.runtimeEnvironmentId ?? undefined
  }
}

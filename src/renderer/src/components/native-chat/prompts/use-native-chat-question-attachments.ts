import { useCallback, useLayoutEffect, useMemo, useRef, type ClipboardEvent } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import { basename } from '@/lib/path'
import { AGENT_SESSION_QUESTION_ANSWER_MAX_ATTACHMENTS } from '#shared/agent-session/requests/prompts/agent-session-question-answer'
import { clipboardEventImageFile } from '#shared/native-chat/input/composer/native-chat-clipboard-event'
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
  readClipboardPasteText
} from '../paste/native-chat-clipboard-payload'
import { NATIVE_CHAT_CONTEXT_PASTE_MAX_BYTES } from '../paste/native-chat-context-paste-limit'

/** One file on a question's answer; `path` is null while it uploads to the chat's host. */
type NativeChatQuestionAttachment = {
  id: string
  question: number
  name: string
  path: string | null
  connectionId?: string
}

/** Where the card's files go: the chat behind it, as its composer would send them. */
export type NativeChatQuestionAttachTo = {
  target: RuntimeClientTarget
  paneKey: string
  tabId: string
  worktreeId?: string
  sessionId: string
  runtimeEnvironmentId: string | null
}

export type NativeChatQuestionAttachments = {
  list: (question: number) => NativeChatQuestionAttachment[]
  sentPaths: (question: number) => string[]
  pending: boolean
  pick: () => void
  paste: (event: ClipboardEvent) => void
  remove: (id: string) => void
  setQuestion: (question: number, takesFiles: boolean) => void
  hostEnvironmentId?: string
  dropScope: string
}

function pastedImageName(): string {
  return translate('components.native-chat.composer.pastedImageLabel', 'Pasted image')
}

// One toast per notice, so a big drop past the limit shows it once.
const notify = (notice: string | null): void => {
  if (notice) {
    toast.error(notice, { id: notice })
  }
}

/** Why a question can't take one more file now, in words for the person; null when it can. */
function questionFileRefusal(
  items: readonly NativeChatQuestionAttachment[],
  question: number,
  takesFiles: boolean,
  collapsed: boolean
): string | null {
  if (collapsed) {
    return translate(
      'components.native-chat.question.attachFolded',
      'Open the question to attach files to its answer.'
    )
  }
  if (!takesFiles) {
    return translate(
      'components.native-chat.question.noAttachments',
      'This question takes a choice only, so files cannot go with it.'
    )
  }
  return items.filter((item) => item.question === question).length >=
    AGENT_SESSION_QUESTION_ANSWER_MAX_ATTACHMENTS
    ? translate(
        'components.native-chat.question.tooManyAttachments',
        'An answer takes up to {{count}} files.',
        { count: AGENT_SESSION_QUESTION_ANSWER_MAX_ATTACHMENTS }
      )
    : null
}

/** Settles a pasted picture's chip: with the saved picture, or without one when the clipboard named files instead. */
async function fillWithPastedImage(
  image: File,
  owner: Parameters<typeof saveNativeChatClipboardImage>[0],
  attachFiles: (paths: string[]) => unknown,
  settle: (path: string | null) => void
): Promise<void> {
  // A file copied in Finder pastes as its icon; the native clipboard names the file itself.
  const read = await readClipboardPasteText(NATIVE_CHAT_CONTEXT_PASTE_MAX_BYTES).catch(() => null)
  if (read && read.copiedFilePaths.length > 0) {
    settle(null)
    await attachFiles(read.copiedFilePaths)
    return
  }
  const saved = await saveNativeChatClipboardImage(owner, { setNotice: notify, eventImage: image })
  settle(saved.status === 'saved' ? saved.tempPath : null)
}

/** Each question's files, through the composer's intake, kept with the prompt's view. */
export function useNativeChatQuestionAttachments({
  memoryKey,
  attachTo,
  disabled,
  collapsed
}: {
  memoryKey?: string
  attachTo: NativeChatQuestionAttachTo
  disabled: boolean
  collapsed: boolean
}): NativeChatQuestionAttachments {
  const [items, setItems] = useNativeChatViewState<NativeChatQuestionAttachment[]>(
    memoryKey === undefined ? undefined : `question-attachments:${memoryKey}`,
    [],
    KEPT_PROMPT_VIEWS
  )
  const itemsRef = useRef(items)
  const questionRef = useRef({ at: 0, takesFiles: false })
  const collapsedRef = useRef(collapsed)
  useLayoutEffect(() => {
    itemsRef.current = items
    collapsedRef.current = collapsed
  }, [items, collapsed])

  const write = useCallback(
    (next: (current: NativeChatQuestionAttachment[]) => NativeChatQuestionAttachment[]) => {
      itemsRef.current = next(itemsRef.current)
      setItems(next)
    },
    [setItems]
  )
  // A file already on the question is attached once.
  const update = useCallback(
    (id: string, path: string | null, connectionId?: string | null): boolean => {
      const item = itemsRef.current.find((entry) => entry.id === id)
      if (!item) {
        return false
      }
      const repeated = itemsRef.current.some(
        (entry) => entry.id !== id && entry.question === item.question && entry.path === path
      )
      write((current) =>
        path === null || repeated
          ? current.filter((entry) => entry.id !== id)
          : current.map((entry) =>
              entry.id === id
                ? { ...entry, path, ...(connectionId ? { connectionId } : {}) }
                : entry
            )
      )
      return true
    },
    [write]
  )

  const begin = useCallback(
    (name: string): string | null => {
      const { at, takesFiles } = questionRef.current
      const refusal = questionFileRefusal(itemsRef.current, at, takesFiles, collapsedRef.current)
      if (refusal !== null) {
        notify(refusal)
        return null
      }
      const item = { id: createNonSecureContextUuid(), question: at, name, path: null }
      write((current) => [...current, item])
      return item.id
    },
    [write]
  )

  const pendingChips = useMemo<NativeChatPendingAttachmentChips>(
    () => ({
      has: (id) => itemsRef.current.some((item) => item.id === id),
      begin: (_previewUrl, pendingName) => begin(pendingName ?? pastedImageName()),
      resolve: (id, path, connectionId) => update(id, path, connectionId),
      drop: (id) => update(id, null),
      attachReferences: (references) =>
        references.map(({ id, path }) => update(id, path)).some(Boolean)
    }),
    [begin, update]
  )

  // Local files skip the upload: the intake hands their paths here, through its chips when it has them.
  const attachResolvedPaths = useCallback(
    (paths: string[], connectionId?: string | null, options?: NativeChatResolvedPathOptions) => {
      if (options?.operation) {
        options.operation.apply(null)
        return
      }
      for (const path of paths) {
        const id = begin(basename(path))
        if (id) {
          update(id, path, connectionId)
        }
      }
    },
    [begin, update]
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
      if (disabled || !event.clipboardData?.types.includes('Files')) {
        return
      }
      const copied = clipboardEventCopiedFilePaths(event)
      if (copied.length > 0) {
        event.preventDefault()
        void captureExternalPaths()(copied)
        return
      }
      const image = clipboardEventImageFile(event)
      if (!image || event.clipboardData?.getData('text/plain')) {
        return
      }
      event.preventDefault()
      // The chip first: a full answer refuses before the clipboard is read.
      const id = begin(pastedImageName())
      if (!id) {
        return
      }
      const attachFiles = captureExternalPaths()
      const owner = resolveAttachmentOwner()
      void fillWithPastedImage(image, owner, attachFiles, (path) => update(id, path))
    },
    [begin, captureExternalPaths, disabled, resolveAttachmentOwner, update]
  )

  const list = useCallback((at: number) => items.filter((item) => item.question === at), [items])
  // Read at send time, so a pick's delayed advance sends the files as they are then.
  const sentPaths = useCallback(
    (at: number) =>
      itemsRef.current.flatMap((item) => (item.question === at && item.path ? [item.path] : [])),
    []
  )
  return {
    list,
    sentPaths,
    pending: items.some((item) => item.path === null),
    pick: drops.pickAttachments,
    paste,
    remove: (id) => void update(id, null),
    setQuestion: (at, takesFiles) => {
      questionRef.current = { at, takesFiles }
    },
    hostEnvironmentId: attachTo.runtimeEnvironmentId ?? undefined,
    dropScope: attachTo.paneKey
  }
}

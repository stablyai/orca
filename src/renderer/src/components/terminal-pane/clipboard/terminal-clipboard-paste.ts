import {
  isClipboardTextTooLargeError,
  isClipboardUnresponsiveError
} from '../../../../../shared/clipboard/clipboard-text'
import type {
  ClipboardPasteContent,
  ReadClipboardPasteContentOptions
} from '../../../../../shared/clipboard/clipboard-paste-content'
import { textOnlyLabelsCopiedFiles } from '../../../../../shared/native-chat/input/composer/native-chat-clipboard-event'
import { TERMINAL_PASTE_MAX_BYTES } from '../input/paste/terminal-paste-limits'
import type { TerminalPasteTextOptions } from '../input/paste/terminal-paste-model'
import {
  beginTerminalPaste,
  type TerminalPasteTurn
} from '../input/paste/terminal-typing-behind-paste'

const LOCAL_FILE_TYPING_HOLD_MS = 1_000

type SaveClipboardImageAsTempFile = (args?: {
  connectionId?: string | null
  runtimeEnvironmentId?: string | null
}) => Promise<string | null>

export type TerminalClipboardCopiedFiles = {
  /** Asked only when the clipboard read skipped its image check. */
  hasImage: () => Promise<boolean | null>
  /** Reports its own failures, like a drop. */
  paste: (paths: string[]) => Promise<void>
  /** A saved local image as the pane's shell reads it: a local WSL pane needs its Linux path. */
  toPaneShellPath: (path: string) => string
}

type PasteTerminalClipboardDeps = {
  terminal: object
  getPtyId?: () => string | null
  readClipboardContent: (
    options: ReadClipboardPasteContentOptions
  ) => Promise<ClipboardPasteContent>
  saveClipboardImageAsTempFile: SaveClipboardImageAsTempFile
  copiedFiles?: TerminalClipboardCopiedFiles
  /** Paths from a DOM paste event; Chromium reads CF_HDROP-only copies (e.g. Zoom) that main cannot. */
  eventCopiedFilePaths?: string[]
  pasteText: (text: string, options?: TerminalPasteTextOptions) => boolean | Promise<boolean>
  connectionId?: string | null
  runtimeEnvironmentId?: string | null
  protectedMultilineTextPasteOptions?: TerminalPasteTextOptions
  onTextPasteError?: (error: unknown) => void
  onImagePasteError?: (error: unknown) => void
  onLocalImagePasted?: (filePath: string) => void
}

export type TerminalClipboardPasteResult =
  | { status: 'pasted'; kind: 'file-paths' | 'image-path' | 'text' }
  | {
      status: 'skipped'
      reason:
        | 'cancelled'
        | 'empty'
        | 'image-paste-failed'
        | 'image-paste-rejected'
        | 'text-paste-failed'
        | 'text-paste-rejected'
        | 'text-too-large'
    }

export async function pasteTerminalClipboard(
  deps: PasteTerminalClipboardDeps
): Promise<TerminalClipboardPasteResult> {
  const turn = beginTerminalPaste(deps.terminal, deps.getPtyId)
  try {
    return await pasteClipboardInTurn(deps, turn)
  } finally {
    turn.end()
  }
}

async function pasteClipboardInTurn(
  {
    readClipboardContent,
    saveClipboardImageAsTempFile,
    copiedFiles,
    eventCopiedFilePaths = [],
    pasteText,
    connectionId,
    runtimeEnvironmentId,
    protectedMultilineTextPasteOptions,
    onTextPasteError,
    onImagePasteError,
    onLocalImagePasted
  }: PasteTerminalClipboardDeps,
  turn: TerminalPasteTurn
): Promise<TerminalClipboardPasteResult> {
  // File-manager copies carry the file names as text; one read returns the file list beside it.
  let content: ClipboardPasteContent = {
    text: '',
    filePaths: [],
    linkHtml: '',
    hasImage: null
  }
  try {
    content = await readClipboardContent({
      maxBytes: TERMINAL_PASTE_MAX_BYTES,
      imageProbe: 'files-without-text',
      settleFirst: true
    })
  } catch (error) {
    if (!(await turn.ready())) {
      turn.drop()
      return { status: 'skipped', reason: 'cancelled' }
    }
    if (isClipboardTextTooLargeError(error)) {
      turn.drop()
      onTextPasteError?.(error)
      return { status: 'skipped', reason: 'text-too-large' }
    }
    if (isClipboardUnresponsiveError(error)) {
      turn.drop()
      throw error
    }
    // Image-only clipboards can reject text reads; still try the screenshot path.
  }
  if (!(await turn.ready())) {
    turn.drop()
    return { status: 'skipped', reason: 'cancelled' }
  }
  // A path is typed once its file is ready: at once locally, but an upload must not hold the keyboard.
  const releaseTypingBeforeLongDelivery = (): void => {
    if (connectionId || runtimeEnvironmentId) {
      turn.end()
    } else {
      setTimeout(turn.end, LOCAL_FILE_TYPING_HOLD_MS)
    }
  }
  const { text } = content
  const copiedFilePaths = content.filePaths.length > 0 ? content.filePaths : eventCopiedFilePaths
  // Unlabelled files beside a picture (screenshot tools, Windows image files) keep the image path.
  if (
    copiedFiles &&
    copiedFilePaths.length > 0 &&
    (text
      ? textOnlyLabelsCopiedFiles(text, copiedFilePaths)
      : !(content.hasImage ?? (await copiedFiles.hasImage().catch(() => false))))
  ) {
    releaseTypingBeforeLongDelivery()
    try {
      await copiedFiles.paste(copiedFilePaths)
    } catch (error) {
      turn.drop()
      throw error
    }
    return { status: 'pasted', kind: 'file-paths' }
  }
  if (text) {
    try {
      const result = await (protectedMultilineTextPasteOptions
        ? pasteText(text, protectedMultilineTextPasteOptions)
        : pasteText(text))
      if (result !== true) {
        turn.drop()
        return { status: 'skipped', reason: 'text-paste-rejected' }
      }
      return { status: 'pasted', kind: 'text' }
    } catch (error) {
      turn.drop()
      onTextPasteError?.(error)
      return { status: 'skipped', reason: 'text-paste-failed' }
    }
  }

  releaseTypingBeforeLongDelivery()
  try {
    const filePath = await saveClipboardImageAsTempFile({ connectionId, runtimeEnvironmentId })
    if (!filePath) {
      return { status: 'skipped', reason: 'empty' }
    }
    const isLocal = !connectionId && !runtimeEnvironmentId
    const pastedPath = isLocal && copiedFiles ? copiedFiles.toPaneShellPath(filePath) : filePath
    const result = await pasteText(pastedPath, {
      // Generated image paths must bypass the Ctrl+C stale-text path.
      forceBracketedPaste: true
    })
    if (result !== true) {
      turn.drop()
      return { status: 'skipped', reason: 'image-paste-rejected' }
    }
    if (isLocal) {
      onLocalImagePasted?.(filePath)
    }
    return { status: 'pasted', kind: 'image-path' }
  } catch (error) {
    turn.drop()
    onImagePasteError?.(error)
    return { status: 'skipped', reason: 'image-paste-failed' }
  }
}

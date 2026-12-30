import {
  clearWindowTimer,
  noWorkspaceImage,
  windowDocument,
  windowSelection,
  type RichMarkdownEditorHost,
  type RichMarkdownEditorHostSeams
} from './document-host-seams'
import type { BlockMarkdownCache } from '../serialization/block-markdown-cache'

// Own all mutable editor state per factory call; module let would leak generation, caret and inset between overlapping mounts.
export type RichMarkdownEditorState = {
  /** The editable surface, read once when the document starts. */
  editor: HTMLElement | null
  /** `editor-content`: the markdown the document last rendered or serialized. */
  lastMarkdown: string
  // Distinguish authored restarts copied between lists from rows split by Enter or paste.
  nextListReset: number
  /** `editor-content`: the loaded note's leading BOM, rejoined on every change. */
  bom: string
  /** `editor-content`: whether the loaded note ended with a trailing newline. */
  trailingNewline: boolean
  /** `editor-content`: whether the loaded note's body is mostly CRLF, so its edited body saves CRLF. */
  crlf: boolean
  /** `editor-content`: the note's front matter, shown read-only on the surface and written back unchanged. */
  frontMatter: string
  // Keep pending-input timer cleared on content replacement; currently unscheduled, but retained cancellation supports future debounce.
  inputTimer: number | null
  /** `editor-content`: blocks already written as markdown, or null before the first write. */
  blockMarkdown: BlockMarkdownCache | null
  /** `editor-content`: the host's generation, echoed back on every change so it can drop stale ones. */
  documentGeneration: number
  /** `editor-content`: whether the surface accepts edits. */
  editable: boolean
  /** `editor-content`: set while the document rewrites itself, so its own input is not a change. */
  suppressInput: boolean
  /** `editor-selection`: the caret captured before a blur could drop it. */
  savedSelectionRange: Range | null
  /** `editor-selection`: whether the last blur was the document's own keyboard dismissal. */
  selectionDroppedOnBlur: boolean
  /** `editor-listeners`: takes the four surface listeners off again, or null before them. */
  removeEditorListeners: (() => void) | null
  /** `editor-format-state`: the focus and caret styles last posted, to suppress repeats. */
  lastFormatKey: string
  /** `editor-format-state`: takes the focus and selection listeners off again, or null before them. */
  removeFormatState: (() => void) | null
  /** `create-rich-markdown-editor-document`: whether the host has taken this document down. */
  stopped: boolean
  /** `editor-content`: this render's workspace image loads, by markdown path. */
  workspaceImageSources: Map<string, Promise<string>>
}

/** The document's whole scope: its state, and the seams to the page that mounted it. */
export type RichMarkdownEditorScope = RichMarkdownEditorState & RichMarkdownEditorHostSeams

// Initialize per-document state to native script’s original defaults.
function createRichMarkdownEditorState(): RichMarkdownEditorState {
  return {
    editor: null,
    lastMarkdown: '',
    // Clipboard HTML can come from a separate editor whose first restart would also be zero.
    nextListReset: Math.floor(Math.random() * 2 ** 40),
    bom: '',
    trailingNewline: false,
    crlf: false,
    frontMatter: '',
    inputTimer: null,
    blockMarkdown: null,
    documentGeneration: 0,
    editable: true,
    suppressInput: false,
    savedSelectionRange: null,
    selectionDroppedOnBlur: false,
    removeEditorListeners: null,
    lastFormatKey: '',
    removeFormatState: null,
    stopped: false,
    workspaceImageSources: new Map()
  }
}

export function createRichMarkdownEditorScope(
  host: RichMarkdownEditorHost
): RichMarkdownEditorScope {
  return {
    ...createRichMarkdownEditorState(),
    clearTimer: host.clearTimer ?? clearWindowTimer,
    getSelection: host.getSelection ?? windowSelection,
    getDocument: host.getDocument ?? windowDocument,
    root: host.root ?? null,
    loadImageSource: host.loadImageSource ?? noWorkspaceImage,
    postToHost: host.postToHost,
    promptForUrl: host.promptForUrl
  }
}

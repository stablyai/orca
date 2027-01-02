import { useEffect, useState, type RefObject } from 'react'
import type { Editor, JSONContent } from '@tiptap/react'
import { Slice, type Fragment, type Node, type ResolvedPos } from '@tiptap/pm/model'
import type { EditorView } from '@tiptap/pm/view'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import {
  getMarkdownRichModeUnsupportedReason,
  KNOWN_MARKDOWN_HTML_TAG_NAMES,
  stripMarkdownCode
} from '../../markdown/render-mode/markdown-rich-mode'
import { ORDERED_LIST_MARKER_PATTERN } from '../lists/rich-markdown-ordered-list-lines'
import { takesOnlyPastedText } from './rich-markdown-paste-target'
import {
  areJoinableLists,
  isNumberedList,
  withNumberedTasksAsText
} from '../lists/rich-markdown-ordered-task-list'
import { encodeRawMarkdownHtmlForRichEditor } from '../raw-source/raw-markdown-html'
import type { RichMarkdownEditorCodec } from '../document/rich-markdown-source-transport'
import { APP_MENU_PASTE_EVENT } from '@/lib/clipboard/menu/app-menu-paste'
import { isClipboardTextTooLargeError } from '#shared/clipboard/clipboard-text'
import { extractFrontMatter } from '#shared/markdown/markdown-front-matter'
import { splitTableCells } from '#shared/markdown/markdown-plain-text'

// A list, heading, quote, fence, table or <details> at the start of a line, or a link anywhere.
const MARKDOWN =
  /^ {0,3}(?:[-*] |\d{1,9}[.)] |#{1,6} |> |```|~~~|\||<details\b)|-:? *\| *:?-|\]\([^\s()]/m
const NUMBERED_LINE = new RegExp(`^\\s*(?:${ORDERED_LIST_MARKER_PATTERN})[.)]\\s`)
// Ends where a numbered line starts to be inside: past the bullet, or level with the fence, which may
// both open on a numbered line.
const NESTED_BLOCK = new RegExp(
  `^\\s*(?:(?:${ORDERED_LIST_MARKER_PATTERN})[.)]\\s+)?(?:[-+*](?=\\s)|(?=\`\`\`|~~~))`
)
// The editor would turn the + lines of a diff into - lines.
const PLUS_LINE = /^\+/m
// The reader scans a paragraph, list item or table row again for each of its markers.
const NEXT_INLINE_TEXT = /\n(?=[ \t>]*(?:\n|\||[-*+] |\d{1,9}[.)] |#{1,6} ))/
const INLINE_MARKERS = /[*~<]+|(?<!\w)_|_(?!\w)/g
// Keeps those scans of all texts, and the ones that write them back, within a 16 ms frame.
const MAX_MARKER_SCAN = 400_000

export type RichMarkdownSourcePaste = ReturnType<typeof createRichMarkdownSourcePaste>

/** Editor handlers that insert pasted Markdown as Markdown; "Paste as plain text" stays literal. */
function createRichMarkdownSourcePaste(codec: RichMarkdownEditorCodec) {
  let plain = false
  return {
    editorProps: {
      // Also called for a text drop, and with `asPlainText` for a code block.
      transformPastedText: (text: string, asPlainText: boolean): string => {
        plain = asPlainText
        return text
      },
      handleDrop: (): boolean => {
        plain = false
        return false
      }
    },
    // A note has paste handlers ahead of this one, which can leave the last paste's mode behind.
    startPaste: (): void => {
      plain = false
    },
    handlePaste: (
      editor: Editor | null,
      view: EditorView,
      event: ClipboardEvent,
      intoFile = false
    ): boolean => {
      const isPlainPaste = plain
      plain = false
      const clipboard = event.clipboardData
      const text = clipboard?.getData('text/plain')
      if (isPlainPaste || !clipboard || !text) {
        return false
      }
      // Code editors add highlighted HTML and the language to the source they copy.
      const isMarkdownFile = clipboard.getData('vscode-editor-data').includes('"mode":"markdown"')
      if (!isMarkdownFile && clipboard.getData('text/html')) {
        return false
      }
      // Read as text, the front matter of a pasted file would become a rule and a heading.
      const hasFrontMatter = intoFile && extractFrontMatter(text) !== null
      const slice = hasFrontMatter ? null : parsePastedMarkdown(editor, codec, text)
      if (!slice) {
        return isMarkdownFile && !intoFile ? view.pasteText(text) : false
      }
      // Without the uiEvent meta, paste rules leave the parsed text alone (an escaped \*, say).
      const { tr } = view.state
      const { $from } = tr.selection
      const firstItem = slice.content.firstChild?.firstChild
      tr.replaceSelection(slice)
      // The first pasted task fills the item at the cursor, which would keep its own tick.
      if (
        slice.openStart > 2 &&
        firstItem?.type.name === 'taskItem' &&
        $from.depth > 2 &&
        $from.index(-1) === 0 &&
        $from.node(-1).type === firstItem.type
      ) {
        tr.setNodeAttribute($from.before(-1), 'checked', firstItem.attrs.checked)
        tr.setNodeAttribute($from.before(-1), 'taskMarker', firstItem.attrs.taskMarker)
      }
      view.dispatch(tr.scrollIntoView().setMeta('paste', true))
      return true
    }
  }
}

export function useRichMarkdownSourcePaste(
  codec: RichMarkdownEditorCodec,
  editorRef: RefObject<Editor | null>,
  pasteLargeText?: (editor: Editor, text: string) => boolean
) {
  const [markdownPaste] = useState(() => createRichMarkdownSourcePaste(codec))
  // The menu's "Paste as plain text" holds no Shift, so its native paste event looks like a normal one.
  useEffect(() => {
    const onMenuPaste = (event: Event): void => {
      const editor = editorRef.current
      const view = editor?.view
      if (
        event.defaultPrevented ||
        !(event instanceof CustomEvent) ||
        event.detail !== 'paste-and-match-style' ||
        !editor ||
        !view?.hasFocus()
      ) {
        return
      }
      event.preventDefault()
      void window.api.ui.readClipboardText().then(
        (text) => {
          if (text && !view.isDestroyed && view.editable && !pasteLargeText?.(editor, text)) {
            view.pasteText(text)
          }
        },
        (error: unknown) => {
          if (isClipboardTextTooLargeError(error)) {
            toast.error(
              translate('auto.hooks.useAppMenuPaste.pasteTooLarge', 'Paste is too large.')
            )
          }
        }
      )
    }
    window.addEventListener(APP_MENU_PASTE_EVENT, onMenuPaste)
    return () => window.removeEventListener(APP_MENU_PASTE_EVENT, onMenuPaste)
  }, [editorRef, pasteLargeText])
  return markdownPaste
}

/** Unfenced code or a log, say: thousands of characters in one paragraph with a `*` or `_` in each line. */
function wouldStall(source: string): boolean {
  let scan = 0
  for (const text of stripMarkdownCode(source).split(NEXT_INLINE_TEXT)) {
    scan += (text.match(INLINE_MARKERS)?.length ?? 0) * text.length
  }
  return scan > MAX_MARKER_SCAN
}

/** Text the editor would drop or rewrite, by the rule that opens a description as plain text. */
function wouldRewrite(source: string): boolean {
  return (
    PLUS_LINE.test(stripMarkdownCode(source)) ||
    getMarkdownRichModeUnsupportedReason(source, { frontMatter: false }) !== null
  )
}

/** Mitigation: Tiptap's numbered-list tokenizer moves a numbered line out of a nested bullet or fence. */
function movesNumberedLine(list: string): boolean {
  let blockIndent = Infinity
  for (const line of list.split('\n')) {
    const isNumbered = NUMBERED_LINE.test(line)
    if (isNumbered && line.length - line.trimStart().length >= blockIndent) {
      return true
    }
    const nestedIndent = NESTED_BLOCK.exec(line)?.[0].length ?? Infinity
    blockIndent = isNumbered ? nestedIndent : Math.min(blockIndent, nestedIndent)
  }
  return false
}

/** Mitigation: Tiptap's task tokenizer cuts two characters off a nested line, even if one is not a space. */
function cutsTaskText(list: string): boolean {
  let itemIndent = Infinity
  return list.split('\n').some((line) => {
    if (line.trim() === '') {
      return false
    }
    const indent = line.length - line.trimStart().length
    itemIndent = Math.min(itemIndent, indent)
    return indent === itemIndent + 1
  })
}

/** Whether the reader drops text of a table (cells beyond the header's) or of a task, or moves a
 *  line of a numbered list. */
function misreadsBlock(token: unknown): boolean {
  if (typeof token !== 'object' || token === null) {
    return false
  }
  if ('type' in token && token.type === 'table' && 'raw' in token && 'header' in token) {
    const columns = Array.isArray(token.header) ? token.header.length : 0
    const rows = String(token.raw).trimEnd().split('\n').slice(2)
    return rows.some((row) => splitTableCells(row.trim()).length > columns)
  }
  if ('raw' in token) {
    const raw = String(token.raw)
    if ('ordered' in token && token.ordered && movesNumberedLine(raw)) {
      return true
    }
    if ('type' in token && token.type === 'taskList' && cutsTaskText(raw)) {
      return true
    }
  }
  // Task lists and <details> keep their blocks under names of their own.
  return Object.values(token).some(misreadsBlock)
}

/** GitHub removes tags it does not know, so `<branch>` must stay text; known tags stay raw HTML. */
function showUnknownTags(node: JSONContent): JSONContent {
  const isBlock = node.type === 'rawMarkdownHtmlBlock'
  if (isBlock || node.type === 'rawMarkdownHtmlInline') {
    const source = String(node.attrs?.value)
    const tagName = /^\s*<\/?([A-Za-z][\w.:-]*)/.exec(source)?.[1]
    if (!tagName || KNOWN_MARKDOWN_HTML_TAG_NAMES.has(tagName.toLowerCase())) {
      return node
    }
    const text = { type: 'text', text: source }
    return isBlock ? { type: 'paragraph', content: [text] } : text
  }
  return node.content ? { ...node, content: node.content.map(showUnknownTags) } : node
}

/** An unknown tag inside a raw HTML block cannot become text on its own. */
function hidesUnknownTag(node: JSONContent): boolean {
  if (node.type === 'rawMarkdownHtmlBlock') {
    const tags = stripMarkdownCode(String(node.attrs?.value)).matchAll(
      /<\/?([A-Za-z][\w.:-]*)(?:\s[^<>]*?)?\/?>/g
    )
    return [...tags].some(([, name]) => !KNOWN_MARKDOWN_HTML_TAG_NAMES.has(name.toLowerCase()))
  }
  return node.content?.some(hidesUnknownTag) ?? false
}

/** False for an item without a paragraph, say; `check()` would also reject code inside bold, which the editor keeps. */
function hasValidContent(node: Node): boolean {
  return node.type.validContent(node.content) && node.children.every(hasValidContent)
}

function parsePastedMarkdown(
  editor: Editor | null,
  codec: RichMarkdownEditorCodec,
  text: string
): Slice | null {
  const source = text.replace(/\r\n?/g, '\n')
  if (!editor?.markdown || !MARKDOWN.test(source) || wouldStall(source) || wouldRewrite(source)) {
    return null
  }
  const { schema, selection } = editor.view.state
  const { $from, $to } = selection
  // The paste goes in at $from, wherever the selection ends.
  if (takesOnlyPastedText($from)) {
    return null
  }
  let content: Fragment
  try {
    const encoded = encodeRawMarkdownHtmlForRichEditor(source, codec)
    const lexer = new codec.marked.Lexer()
    const blocks = lexer.blockTokens(encoded, lexer.tokens)
    // `wouldRewrite` misses a definition inside a list or quote, such as `- [ERROR]: timeout`.
    if (Object.keys(lexer.tokens.links).length > 0 || misreadsBlock(blocks)) {
      return null
    }
    const parsed = showUnknownTags(editor.markdown.parse(encoded))
    // The reader does not decode an envelope in indented code or a link title.
    if (
      JSON.stringify(parsed).includes(codec.transport.authoredPrefix) ||
      hidesUnknownTag(parsed)
    ) {
      return null
    }
    const document = schema.nodeFromJSON(parsed)
    if (!hasValidContent(document)) {
      return null
    }
    // In a plain numbered list, tasks continue the list with their markers as text.
    const joinsPlainList =
      $from.parentOffset === 0 &&
      $from.depth > 2 &&
      $from.node(-2).type === schema.nodes.orderedList &&
      isNumberedList(document.firstChild)
    content = (joinsPlainList ? withNumberedTasksAsText(document) : document).content
  } catch {
    // The parser recurses per nesting level, so thousands of `> ` overflow the stack.
    return null
  }
  const startsWithText = content.firstChild?.type === schema.nodes.paragraph
  const endsWithText = content.lastChild?.type === schema.nodes.paragraph
  const replacesBlock = $from.parentOffset === 0 && $to.parentOffset === $to.parent.content.size
  if (!startsWithText && !replacesBlock && !source.trim().includes('\n')) {
    return null
  }
  // Open, a heading, list or quote would lose its marker to the text around it.
  const { openStart, openEnd } = Slice.maxOpen(content, false)
  const slice = new Slice(
    content,
    content.firstChild?.type !== schema.nodes.blockquote &&
      (startsWithText || canStartAt($from, content.firstChild))
      ? openStart
      : 0,
    endsWithText || $to.parentOffset === $to.parent.content.size ? openEnd : 0
  )
  // One empty block, from a lone ``` or `- `, would insert nothing and still delete the selection.
  return slice.size > 0 ? slice : null
}

/** A list item starts with text, so another block goes below it; only items of the same kind join its list. */
function canStartAt($from: ResolvedPos, block: Node | null): boolean {
  if ($from.parentOffset > 0 || !block) {
    return false
  }
  if ($from.depth === 0) {
    return true
  }
  const index = $from.index(-1)
  const item = $from.node(-1)
  // Below a task's own text, a pasted task needs an item of its own to keep its tick.
  if (index > 0 && item.type.name === 'taskItem' && block.firstChild?.type === item.type) {
    return false
  }
  return (
    item.canReplaceWith(index, index + 1, block.type) ||
    ($from.depth > 2 && areJoinableLists($from.node(-2), block))
  )
}

import { normalizeDetailsOpeningTag } from '../../rich-markdown/details/details-markdown-html'
import { Editor, getSchema } from '@tiptap/core'
import { MarkdownManager } from '@tiptap/markdown'
import { hasMarkdownReferenceDefinitionLines } from '../source-scanning/markdown-reference-link-normalization'
import { encodeRawMarkdownHtmlForRichEditor } from '../../rich-markdown/raw-source/raw-markdown-html'
import { createRichMarkdownExtensions } from '../../rich-markdown/schema/rich-markdown-extensions'
import {
  createRichMarkdownEditorCodec,
  type RichMarkdownEditorCodec
} from '../../rich-markdown/document/rich-markdown-source-transport'
import { createRichMarkdownHtmlSuperscriptLinkContext } from '../../rich-markdown/citations/rich-markdown-html-superscript-link-context'

function createRoundTripExtensions(codec: RichMarkdownEditorCodec) {
  return createRichMarkdownExtensions({
    codec,
    hidesIndentation: true,
    htmlSuperscriptLinks: true,
    htmlSuperscriptLinkContext: createRichMarkdownHtmlSuperscriptLinkContext({
      sourceFilePath: '',
      worktreeId: '',
      worktreeRoot: null,
      sourceOwner: { kind: 'unknown' }
    })
  })
}

function createRoundTripMarkdownManager(
  codec: RichMarkdownEditorCodec,
  extensions = createRoundTripExtensions(codec)
): MarkdownManager {
  return new MarkdownManager({ marked: codec.marked, markedOptions: { gfm: true }, extensions })
}

/** Rich mode drops definitions: the encoder strips its own, and the production parser consumes the rest. */
export function hasRichMarkdownReferenceDefinition(content: string): boolean {
  if (hasMarkdownReferenceDefinitionLines(content)) {
    return true
  }
  try {
    const codec = createRichMarkdownEditorCodec()
    const { instance } = createRoundTripMarkdownManager(codec)
    // Lex the encoded source like MarkdownManager.parse: HTML placeholders and extension blocks can expose definitions.
    const encoded = encodeRawMarkdownHtmlForRichEditor(content, codec, {
      htmlSuperscriptLinks: true
    })
    return Object.keys(instance.lexer(encoded).links).length > 0
  } catch {
    // Deeply nested containers can overflow marked's recursive lexer.
    return true
  }
}

/** Validate encoded passthrough markup with the production parser, without an EditorView. */
export function getRichMarkdownPassthroughOutput(
  encoded: string,
  codec: RichMarkdownEditorCodec
): string | null {
  try {
    const extensions = createRoundTripExtensions(codec)
    const manager = createRoundTripMarkdownManager(codec, extensions)
    const document = manager.parse(encoded)
    getSchema(extensions).nodeFromJSON(document).check()
    return manager.serialize(document)
  } catch {
    return null
  }
}

export function getRichMarkdownRoundTripOutput(content: string): string | null {
  try {
    const codec = createRichMarkdownEditorCodec()
    const editor = new Editor({
      element: null,
      extensions: createRoundTripExtensions(codec),
      content: encodeRawMarkdownHtmlForRichEditor(content, codec, {
        htmlSuperscriptLinks: true
      }),
      contentType: 'markdown'
    })
    try {
      return editor.getMarkdown()
    } finally {
      editor.destroy()
    }
  } catch {
    return null
  }
}

function cutLineIndents(text: string): string {
  return text.replace(/\n[ \t]+(?![ \t]|>[ \t]*>)/g, '\n')
}

// Why: callers strip inline code from both sides because code spans are not HTML.
export function preservesEmbeddedHtml(
  contentWithoutCode: string,
  roundTripOutput: string
): boolean {
  return (
    containsHtmlFragments(contentWithoutCode, roundTripOutput) ||
    // A list writes its own indentation in front of the lines of a tag or comment.
    containsHtmlFragments(cutLineIndents(contentWithoutCode), cutLineIndents(roundTripOutput))
  )
}

function containsHtmlFragments(source: string, output: string): boolean {
  let searchIndex = 0
  return forEachEmbeddedHtmlFragment(source, (fragment) => {
    const normalized = normalizeDetailsOpeningTag(fragment)
    const exactIndex = output.indexOf(fragment, searchIndex)
    // Details serialization canonicalizes supported attributes.
    const normalizedIndex = normalized === fragment ? -1 : output.indexOf(normalized, searchIndex)
    const useNormalized =
      normalizedIndex !== -1 && (exactIndex === -1 || normalizedIndex < exactIndex)
    const foundIndex = useNormalized ? normalizedIndex : exactIndex
    if (foundIndex === -1) {
      return false
    }
    searchIndex = foundIndex + (useNormalized ? normalized.length : fragment.length)
    return true
  })
}

function forEachEmbeddedHtmlFragment(
  content: string,
  visit: (fragment: string) => boolean
): boolean {
  const lastCommentClose = content.lastIndexOf('-->')
  for (let index = 0; index < content.length; index++) {
    if (content.charCodeAt(index) !== 60) {
      continue
    }

    let fragmentEnd: number | null = null
    if (content.startsWith('<!--', index)) {
      const commentEnd = index + 4 <= lastCommentClose ? content.indexOf('-->', index + 4) : -1
      fragmentEnd = commentEnd === -1 ? null : commentEnd + 3
    } else {
      fragmentEnd = getHtmlTagEnd(content, index)
    }

    if (fragmentEnd === null) {
      continue
    }

    if (!visit(content.slice(index, fragmentEnd))) {
      return false
    }
    index = fragmentEnd - 1
  }

  return true
}

function getHtmlTagEnd(content: string, startIndex: number): number | null {
  let index = startIndex + 1

  if (content.charCodeAt(index) === 47) {
    index++
  }

  if (!isHtmlTagNameStart(content.charCodeAt(index))) {
    return null
  }
  index++

  while (isHtmlTagNamePart(content.charCodeAt(index))) {
    index++
  }

  const nextCode = content.charCodeAt(index)
  if (nextCode === 62) {
    return index + 1
  }
  if (nextCode === 47 && content.charCodeAt(index + 1) === 62) {
    return index + 2
  }
  if (!isHtmlWhitespace(nextCode)) {
    return null
  }

  index++
  while (index < content.length) {
    const code = content.charCodeAt(index)
    if (code === 60) {
      return null
    }
    if (code === 62) {
      return index + 1
    }
    index++
  }

  return null
}

function isHtmlTagNameStart(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122)
}

function isHtmlTagNamePart(code: number): boolean {
  return (
    isHtmlTagNameStart(code) ||
    (code >= 48 && code <= 57) ||
    code === 95 ||
    code === 46 ||
    code === 58 ||
    code === 45
  )
}

function isHtmlWhitespace(code: number): boolean {
  return code === 9 || code === 10 || code === 11 || code === 12 || code === 13 || code === 32
}

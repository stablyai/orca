import type { Editor } from '@tiptap/react'
import { encodeRawMarkdownHtmlForRichEditor } from '@/components/editor/rich-markdown/raw-source/raw-markdown-html'
import {
  isRichMarkdownSourceOf,
  registerRichMarkdownBlockSource
} from '@/components/editor/rich-markdown/document/rich-markdown-block-source'
import { commitRichMarkdownSerialization } from '@/components/editor/rich-markdown/document/rich-markdown-serialization-commit'
import type { RichMarkdownEditorCodec } from '@/components/editor/rich-markdown/document/rich-markdown-source-transport'
import { normalizeSoftBreaks } from '@/components/editor/rich-markdown/schema/rich-markdown-normalize'

export type GitHubComposerMarkdown = {
  /** Take over the text a new editor was created with. */
  open: (editor: Editor, value: string) => void
  /** The draft to report after an edit, or null while this module changes the document itself. */
  read: (editor: Editor) => string | null
  /** The given text with only the edited lines changed; parses the document, so not for every key press. */
  merge: (editor: Editor) => string
  /** Bring the editor in step with the parent's value. */
  sync: (editor: Editor, value: string) => void
}

/** The editor spells Markdown its own way, so only the edited lines may differ from the given text. */
export function createGitHubComposerMarkdown(
  initialValue: string,
  codec: RichMarkdownEditorCodec
): GitHubComposerMarkdown {
  let applying = false
  let lastSynced = initialValue
  let source = initialValue
  let canonical = initialValue

  const load = (editor: Editor, value: string, setContent?: () => void): void => {
    applying = true
    try {
      setContent?.()
      normalizeSoftBreaks(editor)
    } finally {
      applying = false
    }
    lastSynced = value
    source = value
    canonical = editor.getMarkdown()
  }

  return {
    open: (editor, value) => {
      registerRichMarkdownBlockSource(editor, codec, false, true)
      load(editor, value)
    },
    read: (editor) => {
      if (applying) {
        return null
      }
      const edited = editor.getMarkdown()
      lastSynced = edited === canonical ? source : edited
      return lastSynced
    },
    merge: (editor) =>
      commitRichMarkdownSerialization(
        editor,
        {
          originalSourceRef: { current: source },
          baseCanonicalRef: { current: canonical },
          lastCommittedMarkdownRef: { current: lastSynced }
        },
        (markdown, edited) => (isRichMarkdownSourceOf(editor, markdown, edited) ? edited : null)
      ).markdown,
    sync: (editor, value) => {
      // Reset on the parent’s post-submit empty value so a successfully posted draft cannot linger.
      if (!value.trim()) {
        if (editor.getMarkdown().trim()) {
          load(editor, '', () => editor.commands.clearContent(true))
        }
        lastSynced = ''
        return
      }
      if (value === lastSynced || value === editor.getMarkdown()) {
        lastSynced = value
        return
      }
      load(editor, value, () =>
        editor.commands.setContent(encodeRawMarkdownHtmlForRichEditor(value, codec), {
          contentType: 'markdown',
          emitUpdate: false
        })
      )
    }
  }
}

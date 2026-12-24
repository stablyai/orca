import type { Editor } from '@tiptap/react'
import { encodeRawMarkdownHtmlForRichEditor } from '@/components/editor/rich-markdown/raw-source/raw-markdown-html'
import {
  mergeRichMarkdownSource,
  type LoadedRichMarkdown
} from '@/components/editor/rich-markdown/document/rich-markdown-block-source'
import { registerRichMarkdownBlockSource } from '@/components/editor/rich-markdown/document/rich-markdown-source-blocks'
import type { RichMarkdownEditorCodec } from '@/components/editor/rich-markdown/document/rich-markdown-source-transport'
import { normalizeSoftBreaks } from '@/components/editor/rich-markdown/schema/rich-markdown-normalize'
import { getRichMarkdownSerializationDocument } from '@/components/editor/rich-markdown/schema/rich-markdown-trailing-paragraph'
import { toLf } from '../../../../shared/editor/saving/editor-line-endings'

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
  let loaded: LoadedRichMarkdown | undefined

  const load = (editor: Editor, value: string, setContent?: () => void): void => {
    applying = true
    let unsplit: LoadedRichMarkdown['unsplit']
    try {
      setContent?.()
      unsplit = getRichMarkdownSerializationDocument(editor)
      normalizeSoftBreaks(editor)
    } finally {
      applying = false
    }
    lastSynced = value
    loaded = {
      source: value,
      canonical: editor.getMarkdown(),
      unsplit,
      document: getRichMarkdownSerializationDocument(editor)
    }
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
      lastSynced = edited === loaded?.canonical ? loaded.source : edited
      return lastSynced
    },
    merge: (editor) => {
      const edited = editor.getMarkdown()
      return loaded ? mergeRichMarkdownSource(editor, loaded, edited) : edited
    },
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
        editor.commands.setContent(encodeRawMarkdownHtmlForRichEditor(toLf(value), codec), {
          contentType: 'markdown',
          emitUpdate: false
        })
      )
    }
  }
}

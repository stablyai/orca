import type { Editor } from '@tiptap/react'
import type { RichMarkdownEditorCodec } from '@/components/editor/rich-markdown/document/rich-markdown-source-transport'
import { keepLoadedCodeEmphasis } from '@/components/editor/rich-markdown/document/rich-markdown-code-emphasis'
import { encodeLoadedMarkdownForRichEditor } from '@/components/editor/rich-markdown/raw-source/raw-markdown-html'
import { normalizeSoftBreaks } from '@/components/editor/rich-markdown/schema/rich-markdown-normalize'
import { toLf } from '#shared/editor/saving/editor-line-endings'

/** Keeps the composer's document and its Markdown source in step. */
export function createGitHubComposerSourceSync(
  initialSource: string,
  codec: RichMarkdownEditorCodec
) {
  let loading = false
  let syncedSource = initialSource
  // The serializer respells some Markdown, so an unedited document must report the source it was loaded from.
  let loaded = { source: initialSource, markdown: initialSource }

  function markLoaded(source: string, markdown: string): void {
    syncedSource = source
    loaded = { source, markdown }
  }

  function load(editor: Editor, source: string, setDocument?: () => void): void {
    loading = true
    try {
      setDocument?.()
      normalizeSoftBreaks(editor)
    } finally {
      loading = false
    }
    keepLoadedCodeEmphasis(editor.state.doc)
    markLoaded(source, editor.getMarkdown())
  }

  return {
    handleCreate: (editor: Editor, source: string): void => load(editor, source),
    /** The new source after a document update, or null when the update did not change it. */
    readEdit: (editor: Editor): string | null => {
      if (loading) {
        return null
      }
      const markdown = editor.getMarkdown()
      const source = markdown === loaded.markdown ? loaded.source : markdown
      if (source === syncedSource) {
        return null
      }
      syncedSource = source
      return source
    },
    showSource: (editor: Editor, source: string): void => {
      if (source === syncedSource) {
        return
      }
      // Reset on the parent’s post-submit empty value so a successfully posted draft cannot linger.
      if (!source.trim()) {
        const markdown = editor.getMarkdown()
        if (markdown.trim()) {
          load(editor, source, () => editor.commands.clearContent(true))
        } else {
          markLoaded(source, markdown)
        }
        return
      }
      if (source === editor.getMarkdown()) {
        markLoaded(source, source)
        return
      }
      load(editor, source, () =>
        editor.commands.setContent(encodeLoadedMarkdownForRichEditor(toLf(source), codec), {
          contentType: 'markdown',
          emitUpdate: false
        })
      )
    }
  }
}

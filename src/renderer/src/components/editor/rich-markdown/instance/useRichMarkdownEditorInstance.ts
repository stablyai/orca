import { useMemo, useRef } from 'react'
import { useEditor, type Editor } from '@tiptap/react'
import { createRichMarkdownExtensions } from '../schema/rich-markdown-extensions'
import {
  createRichMarkdownEditorConfig,
  type EditorConfigParams
} from './rich-markdown-editor-config'

export function useRichMarkdownEditorInstance(params: EditorConfigParams): Editor | null {
  const { content: _liveContent, ...stableParams } = params
  // Tiptap only reads options.content on initial mount; later updates go through useRichMarkdownProgrammaticSync.
  const initialContentRef = useRef(params.content)
  const extensions = useMemo(
    () =>
      createRichMarkdownExtensions({
        codec: stableParams.codec,
        includePlaceholder: true,
        htmlSuperscriptLinks: true,
        htmlSuperscriptLinkContext: stableParams.htmlSuperscriptLinkContext
      }),
    [stableParams.codec, stableParams.htmlSuperscriptLinkContext]
  )
  const editor = useEditor(
    useMemo(
      () => ({
        extensions,
        ...createRichMarkdownEditorConfig({ ...stableParams, content: initialContentRef.current })
      }),
      // eslint-disable-next-line react-hooks/exhaustive-deps
      [extensions, ...Object.values(stableParams)]
    ),
    // Empty dependencies update Tiptap options without recreating the editor, preserving selection/history instead of reparsing content.
    []
  )
  params.editorRef.current = editor ?? null
  return editor
}

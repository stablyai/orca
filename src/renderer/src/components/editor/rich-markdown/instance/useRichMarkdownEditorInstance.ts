import { useLayoutEffect, useMemo, useState } from 'react'
import { useEditor, type Editor } from '@tiptap/react'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { RichMarkdownColorSwatches } from '@/components/editor/rich-markdown/schema/rich-markdown-color-swatches'
import { setRichMarkdownCommittedSource } from '../document/rich-markdown-source-blocks'
import { encodeLoadedMarkdownForRichEditor } from '../raw-source/raw-markdown-html'
import { createRichMarkdownExtensions } from '../schema/rich-markdown-extensions'
import {
  createRichMarkdownEditorConfig,
  type EditorConfigParams
} from './rich-markdown-editor-config'

export function useRichMarkdownEditorInstance(params: EditorConfigParams): Editor | null {
  const readParams = useLatestHandler(() => params)
  // Encode initial markdown once; subsequent external content updates sync via editor.commands.setContent.
  const [initialContent] = useState(() =>
    encodeLoadedMarkdownForRichEditor(params.content, params.codec, {
      htmlSuperscriptLinks: true
    })
  )
  const extensions = useMemo(
    () =>
      createRichMarkdownExtensions({
        codec: params.codec,
        includePlaceholder: true,
        hidesIndentation: true,
        htmlSuperscriptLinks: true,
        htmlSuperscriptLinkContext: params.htmlSuperscriptLinkContext
      }).concat(RichMarkdownColorSwatches),
    [params.codec, params.htmlSuperscriptLinkContext]
  )
  const {
    codec,
    htmlSuperscriptLinkContext,
    filePath,
    worktreeId,
    worktreeRoot,
    externalSshTargetId,
    runtimeEnvironmentId,
    isMac,
    richMarkdownSpellcheckEnabled,
    runtimeTarget,
    fileId
  } = params
  const editorConfig = useMemo(
    () => ({
      extensions,
      ...createRichMarkdownEditorConfig(readParams, initialContent, {
        codec,
        htmlSuperscriptLinkContext,
        filePath,
        worktreeId,
        worktreeRoot,
        externalSshTargetId,
        runtimeEnvironmentId,
        isMac,
        richMarkdownSpellcheckEnabled,
        runtimeTarget,
        fileId
      })
    }),
    [
      codec,
      extensions,
      externalSshTargetId,
      fileId,
      filePath,
      htmlSuperscriptLinkContext,
      initialContent,
      isMac,
      readParams,
      richMarkdownSpellcheckEnabled,
      runtimeEnvironmentId,
      runtimeTarget,
      worktreeId,
      worktreeRoot
    ]
  )
  const editor = useEditor(
    editorConfig,
    // Empty dependencies update Tiptap options without recreating the editor, preserving selection/history instead of reparsing content.
    []
  )
  params.editorRef.current = editor ?? null
  // Existing notes are placed on mount, before Tiptap's delayed onCreate.
  useLayoutEffect(() => {
    if (editor) {
      setRichMarkdownCommittedSource(editor, readParams().content)
    }
  }, [editor, readParams])
  return editor
}

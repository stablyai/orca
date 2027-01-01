import { useLayoutEffect, useMemo, useState } from 'react'
import { useEditor, type Editor } from '@tiptap/react'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { RichMarkdownColorSwatches } from '@/components/editor/rich-markdown/schema/rich-markdown-color-swatches'
import { setRichMarkdownCommittedSource } from '../document/rich-markdown-source-blocks'
import { encodeLoadedMarkdownForRichEditor } from '../raw-source/raw-markdown-html'
import { handleRichMarkdownLargeTextPaste } from '../clipboard/rich-markdown-large-text-paste'
import { useRichMarkdownSourcePaste } from '../clipboard/rich-markdown-source-paste'
import { createRichMarkdownExtensions } from '../schema/rich-markdown-extensions'
import {
  createRichMarkdownEditorConfig,
  type EditorConfigParams
} from './rich-markdown-editor-config'

const pasteLargeText = (editor: Editor, text: string): boolean =>
  handleRichMarkdownLargeTextPaste(editor, new ClipboardEvent('paste'), { plainTextOverride: text })

export function useRichMarkdownEditorInstance(params: EditorConfigParams): Editor | null {
  const readParams = useLatestHandler(() => params)
  // Encode initial markdown once; subsequent external content updates sync via editor.commands.setContent.
  const [initialContent] = useState(() =>
    encodeLoadedMarkdownForRichEditor(params.content, params.codec, {
      htmlSuperscriptLinks: true
    })
  )
  const sourcePaste = useRichMarkdownSourcePaste(params.codec, params.editorRef, pasteLargeText)
  const extensions = useMemo(
    () =>
      createRichMarkdownExtensions({
        codec: params.codec,
        includePlaceholder: true,
        pageTitleMode: params.pageTitleMode,
        hidesIndentation: true,
        htmlSuperscriptLinks: true,
        htmlSuperscriptLinkContext: params.htmlSuperscriptLinkContext
      }).concat(RichMarkdownColorSwatches),
    [params.codec, params.htmlSuperscriptLinkContext, params.pageTitleMode]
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
        fileId,
        sourcePaste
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
      sourcePaste,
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

import type { Editor } from '@tiptap/react'
import { useAppStore } from '@/store/index'
import { getEditorFileReadContext } from '@/lib/editor/file-operations/editor-file-operation-owner'
import { basename } from '@/lib/path'
import * as docTemplates from '@/lib/editor/markdown/documents/markdown-document-templates'
import { requestMarkdownTemplateSelection } from '@/lib/editor/markdown/documents/markdown-template-picker-request'
import { extractFrontMatter } from '#shared/markdown/markdown-front-matter'
import { getCachedMarkdownRichModeEligibility } from '../../markdown/render-mode/markdown-rich-mode-eligibility-cache'
import type { RichMarkdownEditorCodec } from '../document/rich-markdown-source-transport'
import * as tpl from './rich-markdown-page-templates'

export type RichMarkdownPageOwner = Parameters<typeof getEditorFileReadContext>[1] & {
  fileId: string
  filePath: string
  relativePath?: string
  worktreeRoot: string | null
}

export const workspaceTemplateReadContext = (o: RichMarkdownPageOwner, root: string | null) =>
  getEditorFileReadContext(useAppStore.getState(), o, root)

/** Lets the person pick a workspace template, fills in its placeholders and puts it on the empty page. */
export async function insertPickedWorkspaceTemplate({
  templates,
  page,
  editor,
  codec,
  stillApplies,
  flushPendingSerialization,
  applyRaw
}: {
  templates: docTemplates.MarkdownDocumentTemplate[]
  /** Live: read after each wait, never copied before it. */
  page: { owner: RichMarkdownPageOwner; templateRoot: string | null }
  editor: Editor
  codec: RichMarkdownEditorCodec
  stillApplies: () => boolean
  flushPendingSerialization: () => void
  applyRaw?: (content: string) => void
}): Promise<void> {
  const sel = await requestMarkdownTemplateSelection(templates, { mode: 'insert' })
  if (sel.type !== 'template' || !stillApplies()) {
    return
  }
  const ctx = workspaceTemplateReadContext(page.owner, page.templateRoot)
  const raw = await docTemplates.readMarkdownDocumentTemplateContent(ctx, sel.template)
  const typed = editor.state.doc.firstChild?.textContent.trim() ?? ''
  const filename = basename(page.owner.filePath)
  const title = typed || docTemplates.getMarkdownTemplateTitleForFileName(filename)
  const md = docTemplates.applyMarkdownTemplatePlaceholders(raw, { title, filename })
  if (!stillApplies() || !md.trim()) {
    return
  }
  const el = getCachedMarkdownRichModeEligibility({ content: md, sizeOverridden: false })
  // A page the rich editor can't hold becomes source text, under the title already typed.
  if (applyRaw && (extractFrontMatter(md) || el.exceedsSizeLimit || el.unsupportedMessage)) {
    flushPendingSerialization()
    const h1 = typed ? editor.getMarkdown().trim() : ''
    applyRaw(tpl.buildWorkspaceTemplateDocumentSource(h1, md))
  } else {
    tpl.insertStarterMarkdownIntoEditor(editor, codec, md, true)
  }
}

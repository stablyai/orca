import React, { createElement as h, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { JSONContent } from '@tiptap/core'
import { useEditorState, type Editor } from '@tiptap/react'
import { CalendarDays, ChartColumn, Ellipsis, ListTodo, MessageSquareText } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { extractIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { getEditorFileReadContext } from '@/lib/editor/file-operations/editor-file-operation-owner'
import { basename } from '@/lib/path'
import * as docTemplates from '@/lib/editor/markdown/documents/markdown-document-templates'
import { requestMarkdownTemplateSelection } from '@/lib/editor/markdown/documents/markdown-template-picker-request'
import { extractFrontMatter } from '#shared/markdown/markdown-front-matter'
import { getCachedMarkdownRichModeEligibility } from '../../markdown/render-mode/markdown-rich-mode-eligibility-cache'
import { getUntitledFileRoot } from '../../panel/untitled-rename/untitled-file-rename-path'
import type { RichMarkdownEditorCodec } from '../document/rich-markdown-source-transport'
import { TABLE_CELL_CHECKBOX_NODE } from '../tables/rich-markdown-cell-checkbox'
import { isEmptyPageBodyForStarters } from '../schema/rich-markdown-placeholder'
import * as tpl from './rich-markdown-page-templates'

type StarterId = tpl.RichMarkdownPageStarterId
type Owner = Parameters<typeof getEditorFileReadContext>[1] & {
  fileId: string
  filePath: string
  relativePath?: string
  worktreeRoot: string | null
}
type Props = {
  editor: Editor | null
  codec: RichMarkdownEditorCodec
  visible?: boolean
  owner: Owner
  flushPendingSerialization: () => boolean
  onApplyRawMarkdownDocument?: (content: string) => void
}
const TAGS: Record<string, string> = Object.fromEntries(
  'paragraph:p bulletList:ul orderedList:ol listItem:li tableRow:tr tableHeader:th tableCell:td'
    .split(' ')
    .map((p) => p.split(':'))
)
const ICONS = [ListTodo, ChartColumn, CalendarDays, MessageSquareText] as const
const BTN = {
  type: 'button',
  variant: 'outline-muted',
  onMouseDown: (e: React.MouseEvent): void => e.preventDefault()
} as const
const isReady = (ed: Editor | null): ed is Editor =>
  Boolean(
    ed && !ed.isDestroyed && ed.isEditable && isEmptyPageBodyForStarters(ed.state.doc, ed.state)
  )
const canApply = (ed: Editor | null): ed is Editor => isReady(ed) && !ed.view?.composing
export { canApply as canApplyRichMarkdownPageStarter }
const readCtx = (o: Owner, root: string | null) =>
  getEditorFileReadContext(useAppStore.getState(), o, root)

export const useRichMarkdownPageStartersVisible = (editor: Editor | null, enabled: boolean) =>
  useEditorState({ editor: enabled ? editor : null, selector: ({ editor: e }) => isReady(e) }) ===
  true

export function resolveRichMarkdownPageTemplateRoot(
  o: Pick<Owner, 'filePath' | 'relativePath' | 'worktreeRoot'>
): string | null {
  return o.worktreeRoot?.trim()
    ? o.worktreeRoot
    : o.filePath.trim() && /[/\\]/.test(o.filePath)
      ? getUntitledFileRoot(
          { filePath: o.filePath, relativePath: o.relativePath ?? '' },
          o.worktreeRoot
        ).trim() || null
      : null
}

function renderPreviewNode(node: JSONContent, key: number): React.ReactNode {
  const t = node.type ?? ''
  if (t === 'text') {
    return node.text ?? null
  }
  const kids = node.content?.map(renderPreviewNode)
  const c = Boolean(node.attrs?.checked)
  const box = () => h('input', { type: 'checkbox', tabIndex: -1, readOnly: true, checked: c })
  const tag =
    t === 'taskList' ? 'ul' : t === 'heading' ? (node.attrs?.level === 3 ? 'h3' : 'h2') : TAGS[t]
  if (t === 'taskItem') {
    const p = { key, 'data-checked': String(c), 'data-type': 'taskItem' }
    return h('li', p, h('label', null, box(), h('span')), h('div', null, kids))
  }
  if (t === TABLE_CELL_CHECKBOX_NODE) {
    const p = { key, className: 'rich-markdown-cell-checkbox', 'data-checked': String(c) }
    return h('span', p, box())
  }
  return t === 'table'
    ? h('div', { key, className: 'tableWrapper' }, h('table', null, h('tbody', null, kids)))
    : h(tag ?? React.Fragment, t === 'taskList' ? { key, 'data-type': 'taskList' } : { key }, kids)
}

export function RichMarkdownPageStarters(props: Props): React.JSX.Element | null {
  const { editor, codec, owner, onApplyRawMarkdownDocument: applyRaw } = props
  const t = useTranslate()
  const derivedVisible = useRichMarkdownPageStartersVisible(editor, props.visible === undefined)
  const visible = props.visible ?? derivedVisible
  const [previewId, setPreviewId] = useState<StarterId | null>(null)
  const [loaded, setLoaded] = useState<[string, docTemplates.MarkdownDocumentTemplate[]]>()
  const templateRoot = resolveRichMarkdownPageTemplateRoot(owner)
  const key = `${owner.worktreeId}\0${templateRoot ?? ''}\0${owner.runtimeEnvironmentId ?? ''}\0${owner.externalSshTargetId ?? ''}`
  const refs = useRef({ mounted: true, picking: false, key, owner, templateRoot })

  useLayoutEffect(() => void Object.assign(refs.current, { key, owner, templateRoot }))
  useEffect(() => {
    if (!visible || !previewId || !editor || editor.isDestroyed) {
      return void (!visible && previewId && setPreviewId(null))
    }
    const onTx = ({ transaction }: { transaction: { docChanged: boolean } }) =>
      (transaction.docChanged || !isReady(editor)) && setPreviewId(null)
    editor.on('transaction', onTx)
    return () => void editor.off('transaction', onTx)
  }, [editor, previewId, visible])
  useEffect(() => {
    const r = refs.current
    r.mounted = true
    if (templateRoot) {
      const done = (list: docTemplates.MarkdownDocumentTemplate[]) =>
        r.mounted && r.key === key && setLoaded([key, list])
      void Promise.resolve()
        .then(() =>
          docTemplates.listMarkdownDocumentTemplates(readCtx(r.owner, templateRoot), templateRoot)
        )
        .then(done, () => done([]))
    }
    return () => void (r.mounted = false)
  }, [key, templateRoot])

  const clear = () => setPreviewId(null)
  const hover = (id: StarterId | null) => ({
    onMouseEnter: () => setPreviewId(id),
    onFocus: () => setPreviewId(id)
  })
  const moreLabel = t('editor.richMarkdown.page.moreTemplates', 'More templates')
  const templates = templateRoot && loaded?.[0] === key ? loaded[1] : []
  const preview = visible ? tpl.getStarterPreviewDocument(editor, previewId) : null
  const labels = [
    t('editor.richMarkdown.page.starterTodo', 'To-do list'),
    t('editor.richMarkdown.page.starterTracker', 'Project tracker'),
    t('editor.richMarkdown.page.starterWeekly', 'Weekly update'),
    t('editor.richMarkdown.page.starterFeedback', 'Feedback tracker')
  ]
  const insert = (md: string) => {
    clear()
    if (canApply(editor)) {
      tpl.insertStarterMarkdownIntoEditor(editor, codec, md)
    }
  }
  const openWorkspacePicker = () => {
    const r = refs.current
    const { fileId, worktreeId } = owner
    const hasOpen = () =>
      useAppStore.getState().openFiles.some((f) => f.id === fileId && f.worktreeId === worktreeId)
    const ok = () =>
      r.mounted && r.key === key && r.owner.fileId === fileId && canApply(editor) && hasOpen()
    if (r.picking || !templates.length || !ok()) {
      return
    }
    r.picking = true
    clear()
    const readErr = t('editor.richMarkdown.page.templateReadError', "Couldn't read template.")
    void (async () => {
      const sel = await requestMarkdownTemplateSelection(templates, { mode: 'insert' })
      if (sel.type !== 'template' || !ok()) {
        return
      }
      const ctx = readCtx(r.owner, r.templateRoot)
      const raw = await docTemplates.readMarkdownDocumentTemplateContent(ctx, sel.template)
      const typed = editor!.state.doc.firstChild?.textContent.trim() ?? ''
      const filename = basename(r.owner.filePath)
      const title = typed || docTemplates.getMarkdownTemplateTitleForFileName(filename)
      const md = docTemplates.applyMarkdownTemplatePlaceholders(raw, { title, filename })
      if (!ok() || !md.trim()) {
        return
      }
      const el = getCachedMarkdownRichModeEligibility({ content: md, sizeOverridden: false })
      if (applyRaw && (extractFrontMatter(md) || el.exceedsSizeLimit || el.unsupportedMessage)) {
        props.flushPendingSerialization()
        const h1 = typed ? editor!.getMarkdown().trim() : ''
        applyRaw(tpl.buildWorkspaceTemplateDocumentSource(h1, md))
      } else {
        tpl.insertStarterMarkdownIntoEditor(editor!, codec, md, true)
      }
    })()
      .catch((e) => r.mounted && toast.error(extractIpcErrorMessage(e, readErr)))
      .finally(() => void (r.picking = false))
  }

  return !visible ? null : (
    <div className="rich-markdown-page-starters" data-rich-markdown-page-starters>
      <div className="rich-markdown-page-starters-row" onMouseLeave={clear}>
        {tpl.RICH_MARKDOWN_PAGE_STARTERS.map((s, i) => (
          <Button
            {...BTN}
            {...hover(s.id)}
            key={s.id}
            size="toolbar"
            data-page-starter={s.id}
            onBlur={() => setPreviewId((c) => (c === s.id ? null : c))}
            onClick={() => insert(s.markdown)}
          >
            {h(ICONS[i], { className: 'size-3.5' })}
            {labels[i]}
          </Button>
        ))}
        {templates.length > 0 && (
          <TooltipProvider>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  {...BTN}
                  {...hover(null)}
                  size="icon-toolbar"
                  aria-label={moreLabel}
                  data-page-starter-more
                  onClick={openWorkspacePicker}
                >
                  <Ellipsis className="size-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom" sideOffset={4}>
                {moreLabel}
              </TooltipContent>
            </Tooltip>
          </TooltipProvider>
        )}
      </div>
      {preview?.content && (
        <div
          className="rich-markdown-editor rich-markdown-page-starter-preview"
          aria-hidden="true"
          data-page-starter-preview={previewId ?? undefined}
        >
          {preview.content.map(renderPreviewNode)}
        </div>
      )}
    </div>
  )
}

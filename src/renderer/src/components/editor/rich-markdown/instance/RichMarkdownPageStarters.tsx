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
import * as pageTemplates from './rich-markdown-page-templates'

type StarterId = pageTemplates.RichMarkdownPageStarterId
type Props = {
  editor: Editor | null
  codec: RichMarkdownEditorCodec
  visible?: boolean
  owner: Parameters<typeof getEditorFileReadContext>[1] & {
    fileId: string
    filePath: string
    relativePath?: string
    worktreeRoot: string | null
  }
  flushPendingSerialization: () => boolean
  onApplyRawMarkdownDocument?: (content: string) => void
}
const TAGS: Record<string, string> = {
  paragraph: 'p',
  bulletList: 'ul',
  orderedList: 'ol',
  listItem: 'li',
  tableRow: 'tr',
  tableHeader: 'th',
  tableCell: 'td'
}
const STARTER_ICONS = [ListTodo, ChartColumn, CalendarDays, MessageSquareText] as const
const BTN = {
  type: 'button' as const,
  variant: 'outline-muted' as const,
  onMouseDown: (e: React.MouseEvent): void => e.preventDefault()
}
const isRichMarkdownPageStartersReady = (ed: Editor | null): ed is Editor =>
  Boolean(
    ed && !ed.isDestroyed && ed.isEditable && isEmptyPageBodyForStarters(ed.state.doc, ed.state)
  )

// Subscribe only when enabled so ordinary documents pay zero editor-state overhead.
export function useRichMarkdownPageStartersVisible(
  editor: Editor | null,
  enabled: boolean
): boolean {
  return (
    useEditorState({
      editor: enabled ? editor : null,
      selector: ({ editor: e }) => isRichMarkdownPageStartersReady(e)
    }) === true
  )
}

export function resolveRichMarkdownPageTemplateRoot(owner: {
  filePath: string
  relativePath?: string
  worktreeRoot: string | null
}): string | null {
  if (owner.worktreeRoot?.trim()) {
    return owner.worktreeRoot
  }
  if (!owner.filePath.trim() || (!owner.filePath.includes('/') && !owner.filePath.includes('\\'))) {
    return null
  }
  const root = getUntitledFileRoot(
    { filePath: owner.filePath, relativePath: owner.relativePath ?? '' },
    owner.worktreeRoot
  ).trim()
  return root || null
}

function renderPreviewNode(node: JSONContent, key: number): React.ReactNode {
  const kids = node.content?.map(renderPreviewNode)
  const c = Boolean(node.attrs?.checked)
  const box = () => h('input', { type: 'checkbox', tabIndex: -1, readOnly: true, checked: c })
  const t = node.type ?? ''
  if (t === 'taskItem') {
    const a = { key, 'data-checked': String(c), 'data-type': 'taskItem' }
    return h('li', a, h('label', null, box(), h('span')), h('div', null, kids))
  }
  if (t === TABLE_CELL_CHECKBOX_NODE) {
    const a = { key, className: 'rich-markdown-cell-checkbox', 'data-checked': String(c) }
    return h('span', a, box())
  }
  const tag = t === 'heading' ? (node.attrs?.level === 3 ? 'h3' : 'h2') : TAGS[t]
  return t === 'text'
    ? (node.text ?? null)
    : t === 'taskList'
      ? h('ul', { key, 'data-type': 'taskList' }, kids)
      : t === 'table'
        ? h('div', { key, className: 'tableWrapper' }, h('table', null, h('tbody', null, kids)))
        : h(tag ?? React.Fragment, { key }, kids)
}

export function RichMarkdownPageStarters(props: Props): React.JSX.Element | null {
  const { editor, codec, owner } = props
  const t = useTranslate()
  const derivedVisible = useRichMarkdownPageStartersVisible(editor, props.visible === undefined)
  const visible = props.visible ?? derivedVisible
  const [previewId, setPreviewId] = useState<StarterId | null>(null)
  const [loaded, setLoaded] = useState<[string, docTemplates.MarkdownDocumentTemplate[]]>()
  const templateRoot = resolveRichMarkdownPageTemplateRoot(owner)
  const key = `${owner.worktreeId}\0${templateRoot ?? ''}\0${owner.runtimeEnvironmentId ?? ''}\0${owner.externalSshTargetId ?? ''}`
  const refs = useRef({ mounted: true, picking: false, key, owner, templateRoot })

  useLayoutEffect(() => void Object.assign(refs.current, { key, owner, templateRoot }))
  // Clear hover previews when the starter row hides or the user edits the document.
  useEffect(() => {
    if (!visible) {
      if (previewId !== null) {
        setPreviewId(null)
      }
      return
    }
    if (!previewId || !editor || editor.isDestroyed) {
      return
    }
    const onTransaction = ({ transaction }: { transaction: { docChanged: boolean } }) => {
      if (transaction.docChanged || !isRichMarkdownPageStartersReady(editor)) {
        setPreviewId(null)
      }
    }
    editor.on('transaction', onTransaction)
    return () => {
      editor.off('transaction', onTransaction)
    }
  }, [editor, previewId, visible])
  // List workspace `.orca/templates` once per eligible page/owner; unavailable hosts quietly hide `…`.
  useEffect(() => {
    const state = refs.current
    state.mounted = true
    if (templateRoot) {
      const done = (list: docTemplates.MarkdownDocumentTemplate[]) =>
        state.mounted && state.key === key && setLoaded([key, list])
      const ctx = () => getEditorFileReadContext(useAppStore.getState(), state.owner, templateRoot)
      void Promise.resolve()
        .then(() => docTemplates.listMarkdownDocumentTemplates(ctx(), templateRoot))
        .then(done, () => done([]))
    }
    return () => void (state.mounted = false)
  }, [key, templateRoot])

  const clear = () => setPreviewId(null)
  const moreLabel = t('editor.richMarkdown.page.moreTemplates', 'More templates')
  const templates = templateRoot && loaded?.[0] === key ? loaded[1] : []
  const preview = visible ? pageTemplates.getStarterPreviewDocument(editor, previewId) : null
  const labels = [
    t('editor.richMarkdown.page.starterTodo', 'To-do list'),
    t('editor.richMarkdown.page.starterTracker', 'Project tracker'),
    t('editor.richMarkdown.page.starterWeekly', 'Weekly update'),
    t('editor.richMarkdown.page.starterFeedback', 'Feedback tracker')
  ]
  const openWorkspacePicker = () => {
    const ok = () =>
      refs.current.mounted &&
      refs.current.key === key &&
      refs.current.owner.fileId === owner.fileId &&
      isRichMarkdownPageStartersReady(editor) &&
      useAppStore
        .getState()
        .openFiles.some((f) => f.id === owner.fileId && f.worktreeId === owner.worktreeId)
    if (refs.current.picking || !templates.length || !ok()) {
      return
    }
    refs.current.picking = true
    clear()
    const readErr = t('editor.richMarkdown.page.templateReadError', "Couldn't read template.")
    void (async () => {
      const sel = await requestMarkdownTemplateSelection(templates, { mode: 'insert' })
      if (sel.type !== 'template' || !ok()) {
        return
      }
      const cur = refs.current.owner
      const ctx = getEditorFileReadContext(useAppStore.getState(), cur, refs.current.templateRoot)
      const raw = await docTemplates.readMarkdownDocumentTemplateContent(ctx, sel.template)
      const typed = editor!.state.doc.firstChild?.textContent.trim() ?? ''
      const filename = basename(cur.filePath)
      const md = docTemplates.applyMarkdownTemplatePlaceholders(raw, {
        title: typed || docTemplates.getMarkdownTemplateTitleForFileName(filename),
        filename
      })
      if (!ok() || !md.trim()) {
        return
      }
      const el = getCachedMarkdownRichModeEligibility({ content: md, sizeOverridden: false })
      if (
        props.onApplyRawMarkdownDocument &&
        (extractFrontMatter(md) || el.exceedsSizeLimit || el.unsupportedMessage)
      ) {
        props.flushPendingSerialization()
        const h1 = typed ? editor!.getMarkdown().trim() : ''
        props.onApplyRawMarkdownDocument(pageTemplates.buildWorkspaceTemplateDocumentSource(h1, md))
      } else {
        pageTemplates.insertStarterMarkdownIntoEditor(editor!, codec, md, true)
      }
    })()
      .catch((e) => refs.current.mounted && toast.error(extractIpcErrorMessage(e, readErr)))
      .finally(() => void (refs.current.picking = false))
  }

  return !visible ? null : (
    <div className="rich-markdown-page-starters" data-rich-markdown-page-starters>
      <div className="rich-markdown-page-starters-row" onMouseLeave={clear}>
        {pageTemplates.RICH_MARKDOWN_PAGE_STARTERS.map((s, i) => {
          const Icon = STARTER_ICONS[i]
          return (
            <Button
              {...BTN}
              key={s.id}
              size="toolbar"
              data-page-starter={s.id}
              onMouseEnter={() => setPreviewId(s.id)}
              onFocus={() => setPreviewId(s.id)}
              onBlur={() => setPreviewId((c) => (c === s.id ? null : c))}
              onClick={() => {
                clear()
                if (isRichMarkdownPageStartersReady(editor)) {
                  pageTemplates.insertStarterMarkdownIntoEditor(editor, codec, s.markdown)
                }
              }}
            >
              <Icon className="size-3.5" />
              {labels[i]}
            </Button>
          )
        })}
        {templates.length > 0 && (
          <TooltipProvider>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  {...BTN}
                  size="icon-toolbar"
                  aria-label={moreLabel}
                  data-page-starter-more
                  onMouseEnter={clear}
                  onFocus={clear}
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

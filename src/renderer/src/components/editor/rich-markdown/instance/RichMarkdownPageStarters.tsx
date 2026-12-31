import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useEditorState, type Editor } from '@tiptap/react'
import { CalendarDays, ChartColumn, Ellipsis, ListTodo, MessageSquareText } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { readPrefersReducedMotion } from '@/hooks/theme/usePrefersReducedMotion'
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
  visible: boolean
  owner: Owner
  flushPendingSerialization: () => boolean
  onApplyRawMarkdownDocument?: (content: string) => void
}
const ICONS = [
  [ListTodo, 'text-[#16a34a]'],
  [ChartColumn, 'text-[#2563eb]'],
  [CalendarDays, 'text-[#db2777]'],
  [MessageSquareText, 'text-[#dc2626]']
] as const
const BTN = {
  type: 'button',
  size: 'toolbar-pill',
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
  const { filePath, relativePath = '', worktreeRoot } = o
  const root = worktreeRoot?.trim()
    ? worktreeRoot
    : /[/\\]/.test(filePath) && getUntitledFileRoot({ filePath, relativePath }, worktreeRoot).trim()
  return root || null
}

export function RichMarkdownPageStarters(props: Props): React.JSX.Element | null {
  const { editor, codec, visible, owner, onApplyRawMarkdownDocument: applyRaw } = props
  const t = useTranslate()
  const [preview, setPreview] = useState<{ id: StarterId; shown: boolean } | null>(null)
  const [loaded, setLoaded] = useState<[string, docTemplates.MarkdownDocumentTemplate[]]>()
  const templateRoot = resolveRichMarkdownPageTemplateRoot(owner)
  const key = `${owner.worktreeId}\0${templateRoot ?? ''}\0${owner.runtimeEnvironmentId ?? ''}\0${owner.externalSshTargetId ?? ''}`
  const refs = useRef({ mounted: true, picking: false, key, owner, templateRoot })

  useLayoutEffect(() => void Object.assign(refs.current, { key, owner, templateRoot }))
  useEffect(() => {
    if (!visible || !preview || !editor || editor.isDestroyed) {
      return void (!visible && preview && setPreview(null))
    }
    const onTx = ({ transaction }: { transaction: { docChanged: boolean } }) =>
      (transaction.docChanged || !isReady(editor)) && setPreview(null)
    editor.on('transaction', onTx)
    return () => void editor.off('transaction', onTx)
  }, [editor, preview, visible])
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

  const clear = () => setPreview(null)
  const show = (id: StarterId, now: boolean) =>
    setPreview((p) => ({ id, shown: now || p?.shown === true }))
  const shownId = visible && preview?.shown ? preview.id : null
  const moreLabel = t('editor.richMarkdown.page.moreTemplates', 'More templates')
  const templates = templateRoot && loaded?.[0] === key ? loaded[1] : []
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
    <div className="rich-markdown-page-starters pt-3 pb-24 select-none">
      <div className="mb-3 flex flex-wrap gap-2" onMouseLeave={clear}>
        {tpl.RICH_MARKDOWN_PAGE_STARTERS.map(({ id, markdown }, i) => {
          const [Icon, color] = ICONS[i]
          return (
            <Button
              {...BTN}
              key={id}
              variant="page-starter"
              data-page-starter={id}
              data-preview={preview?.id === id ? (preview.shown ? 'shown' : 'fill') : undefined}
              onMouseEnter={() => show(id, readPrefersReducedMotion())}
              onMouseLeave={() => setPreview((p) => (p?.shown ? p : null))}
              onAnimationEnd={() => setPreview((p) => (p?.id === id ? { id, shown: true } : p))}
              onFocus={() => show(id, true)}
              onBlur={() => setPreview((p) => (p?.id === id ? null : p))}
              onClick={() => insert(markdown)}
            >
              <Icon className={`size-3.5 ${color}`} />
              {labels[i]}
            </Button>
          )
        })}
        {templates.length > 0 && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                {...BTN}
                variant="outline-muted"
                aria-label={moreLabel}
                onMouseEnter={clear}
                onClick={openWorkspacePicker}
              >
                <Ellipsis className="size-3.5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom" sideOffset={4}>
              {moreLabel}
            </TooltipContent>
          </Tooltip>
        )}
      </div>
      {shownId && (
        <div
          key={shownId}
          ref={(el) =>
            void (el?.firstChild || el?.append(tpl.renderStarterPreview(editor!, shownId)))
          }
          className="rich-markdown-editor rich-markdown-page-starter-preview p-0! opacity-62 *:first:mt-[1.1em]!"
          aria-hidden="true"
          inert
          data-page-starter-preview={shownId}
        />
      )}
    </div>
  )
}

import {
  createContext,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type RefObject,
  type SetStateAction
} from 'react'
import { Check, Copy, Download, Maximize2, type LucideIcon } from 'lucide-react'
import { toast } from 'sonner'
import type { CommentMarkdownExtension } from '@/components/comment-markdown/CommentMarkdown'
import { CommentMarkdownBlockLineContext } from '@/components/comment-markdown/comment-markdown-code-renderers'
import { createDocumentCommentMarkdownComponents } from '@/components/comment-markdown/comment-markdown-element-renderers'
import { markdownNodeDirection } from '@/components/comment-markdown/markdown-text-direction'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { NativeChatMarkdownCodeBlockContext } from './native-chat-markdown-code-block-context'
import { tableCsv, remarkChatTables, rehypeChatTables } from './native-chat-table'

const { table: DocumentTable } = createDocumentCommentMarkdownComponents()

type Preview = {
  id: string
  markdown: string
  table: ReactNode
  trigger: HTMLButtonElement
}
const PreviewContext = createContext<Dispatch<SetStateAction<Preview | null>> | null>(null)

function TableAction({
  label,
  icon: Icon,
  onClick,
  buttonRef
}: {
  label: string
  icon: LucideIcon
  onClick: () => void
  buttonRef?: RefObject<HTMLButtonElement | null>
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          ref={buttonRef}
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-label={label}
          onClick={onClick}
        >
          <Icon className="size-3.5" />
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

function TableActions({
  markdown,
  container,
  children
}: {
  markdown: string
  container: RefObject<HTMLDivElement | null>
  children?: ReactNode
}) {
  const t = useTranslate()
  const [copied, setCopied] = useState(false)
  const timer = useRef<number | undefined>(undefined)
  useLayoutEffect(() => () => window.clearTimeout(timer.current), [])
  async function copy() {
    try {
      await window.api.ui.writeClipboardText(markdown)
      setCopied(true)
      window.clearTimeout(timer.current)
      timer.current = window.setTimeout(() => setCopied(false), 1500)
    } catch {
      setCopied(false)
    }
  }
  async function save() {
    const table = container.current?.querySelector('table')
    if (!table) {
      return
    }
    const rows = Array.from(table.rows, (row) => Array.from(row.cells, (cell) => cell.innerText))
    try {
      await window.api.fs.saveDownloadedFile({
        suggestedName: 'table.csv',
        content: tableCsv(rows),
        encoding: 'utf8'
      })
    } catch {
      toast.error(t('components.native-chat.table.exportFailed', 'Could not export CSV'))
    }
  }
  return (
    <div
      data-native-chat-find-skip
      className="flex select-none items-center gap-0.5 text-muted-foreground"
    >
      <TableAction
        label={t('components.native-chat.table.copy', 'Copy Markdown')}
        icon={copied ? Check : Copy}
        onClick={copy}
      />
      <TableAction
        label={t('components.native-chat.table.export', 'Export CSV')}
        icon={Download}
        onClick={save}
      />
      {children}
    </div>
  )
}

export function NativeChatTableProvider({
  children,
  resetKey
}: {
  children: ReactNode
  resetKey?: string
}) {
  const t = useTranslate()
  const [preview, setPreview] = useState<Preview | null>(null)
  const container = useRef<HTMLDivElement>(null)
  const [previousKey, setPreviousKey] = useState(resetKey)
  if (previousKey !== resetKey) {
    setPreviousKey(resetKey)
    setPreview(null)
  }
  return (
    <PreviewContext.Provider value={setPreview}>
      {children}
      {preview && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) {
              setPreview(null)
            }
          }}
        >
          <DialogContent
            surface="opaque-panel"
            aria-describedby={undefined}
            className="grid-rows-[auto_minmax(0,1fr)] max-h-[calc(100dvh-3rem)] w-[calc(100vw-3rem)] max-w-none overflow-hidden sm:max-w-none"
            onCloseAutoFocus={(event) => {
              event.preventDefault()
              preview.trigger.focus({ preventScroll: true })
            }}
          >
            <div className="flex items-center justify-between border-b py-3 pl-4 pr-12">
              <DialogTitle size="compact">
                {t('components.native-chat.table.title', 'Table')}
              </DialogTitle>
              <TableActions markdown={preview.markdown} container={container} />
            </div>
            <div
              ref={container}
              className="native-chat-markdown scrollbar-sleek overflow-auto text-sm [&_thead]:sticky [&_thead]:top-0 [&_thead]:z-10 [&_thead]:bg-popover"
            >
              {preview.table}
            </div>
          </DialogContent>
        </Dialog>
      )}
    </PreviewContext.Provider>
  )
}

const NativeChatTable: CommentMarkdownExtension['components']['table'] = (props) => {
  const t = useTranslate()
  const setPreview = useContext(PreviewContext)
  const { rowKey } = useContext(NativeChatMarkdownCodeBlockContext)
  const blockLine = useContext(CommentMarkdownBlockLineContext)
  const container = useRef<HTMLDivElement>(null)
  const expand = useRef<HTMLButtonElement>(null)
  const markdown = props.node?.properties.chatTableSource
  const id = `${rowKey}:${blockLine + (props.node?.position?.start.line ?? 1) - 1}`
  const table = useMemo(
    () => (
      <table
        dir={markdownNodeDirection(props.node)}
        className="min-w-full border-collapse [&_td]:border [&_td]:border-border/50 [&_td]:px-2 [&_td]:py-1.5 [&_th]:border [&_th]:border-border/50 [&_th]:bg-muted/60 [&_th]:px-2 [&_th]:py-1.5 [&_th]:text-start [&_th]:font-semibold"
      >
        {props.children}
      </table>
    ),
    [props.node, props.children]
  )
  // Keep the last snapshot across row unmounts. A recut block republishes under the same document line.
  useLayoutEffect(() => {
    const trigger = expand.current
    if (trigger && typeof markdown === 'string') {
      setPreview?.((current) => (current?.id === id ? { id, markdown, table, trigger } : current))
    }
  }, [id, markdown, table, setPreview])
  if (typeof markdown !== 'string' || !setPreview) {
    return typeof DocumentTable === 'function' ? (
      <DocumentTable {...props} />
    ) : (
      <table>{props.children}</table>
    )
  }
  return (
    <div className="group/table relative my-3 max-w-full rounded-md border border-border/60">
      <div className="absolute bottom-full right-0 z-10 pb-1 opacity-100 transition-opacity can-hover:pointer-events-none can-hover:opacity-0 group-hover/table:pointer-events-auto group-hover/table:opacity-100 group-focus-within/table:pointer-events-auto group-focus-within/table:opacity-100">
        <div className="rounded-md border border-border/60 bg-popover/95 p-0.5 shadow-xs backdrop-blur-xs">
          <TableActions markdown={markdown} container={container}>
            <TableAction
              buttonRef={expand}
              label={t('components.native-chat.table.expand', 'Expand table')}
              icon={Maximize2}
              onClick={() => {
                if (expand.current) {
                  setPreview({ id, markdown, table, trigger: expand.current })
                }
              }}
            />
          </TableActions>
        </div>
      </div>
      <div ref={container} className="scrollbar-sleek overflow-x-auto rounded-md">
        {table}
      </div>
    </div>
  )
}

export function withChatTables(base: CommentMarkdownExtension): CommentMarkdownExtension {
  return {
    ...base,
    remarkPlugins: [...base.remarkPlugins, remarkChatTables],
    rehypePlugins: [...(base.rehypePlugins ?? []), rehypeChatTables],
    components: { ...base.components, table: NativeChatTable }
  }
}

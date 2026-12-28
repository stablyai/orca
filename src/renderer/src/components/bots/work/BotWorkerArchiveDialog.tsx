import { useCallback, useEffect, useState } from 'react'
import { AlertTriangle, Archive, Loader2, Terminal } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { uiDateTimeFormat } from '@/i18n/ui-intl-formatters'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { ipcOrRuntimeTargetForHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  BOT_WORKER_ARCHIVE_READ_METHOD,
  unavailableArchiveMessage,
  type BotWorkerArchiveAttempt,
  type BotWorkerArchiveReadResult
} from '#shared/bots/work/bot-worker-archive'
import type { NativeChatBlock, NativeChatMessage } from '#shared/native-chat/native-chat-types'
import {
  readBotWorkerArchiveModalRequest,
  type BotWorkerArchiveModalRequest
} from '@/lib/bot-worker-archive-modal'

type ArchivePreviewState =
  | { kind: 'loading' }
  | { kind: 'loaded'; result: BotWorkerArchiveReadResult }
  | { kind: 'error'; message: string }

function formatTimestamp(ms: number | null, locale: string): string | null {
  if (ms === null || !Number.isFinite(ms)) {
    return null
  }
  try {
    return uiDateTimeFormat(
      { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' },
      locale
    ).format(ms)
  } catch {
    return null
  }
}

function blockKeyBase(block: NativeChatBlock): string {
  switch (block.type) {
    case 'text':
      return `text:${block.text.slice(0, 32)}`
    case 'tool-call':
      return `tool-call:${block.name}`
    case 'tool-result':
      return `tool-result:${block.output.slice(0, 32)}`
    case 'image-ref':
      return `image-ref:${block.alt ?? ''}`
    case 'subagent-group':
    case 'subagent':
    case 'background-task':
      return block.type
  }
}

function renderBlock(block: NativeChatBlock, key: string, t: Translate): React.JSX.Element {
  switch (block.type) {
    case 'text':
      return (
        <div
          key={key}
          className="whitespace-pre-wrap break-words text-[13px] leading-relaxed text-foreground"
        >
          {block.text}
        </div>
      )
    case 'tool-call':
      return (
        <div
          key={key}
          className="rounded-md border border-border bg-muted/40 px-2.5 py-1.5 font-mono text-xs text-muted-foreground"
        >
          <span className="font-medium text-foreground">{block.name}</span>
          {block.input !== undefined ? (
            <pre className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap break-all text-2xs scrollbar-sleek">
              {typeof block.input === 'string' ? block.input : JSON.stringify(block.input, null, 2)}
            </pre>
          ) : null}
        </div>
      )
    case 'tool-result':
      return (
        <pre
          key={key}
          className="max-h-40 overflow-auto rounded-md border border-border bg-muted/25 px-2.5 py-1.5 font-mono text-2xs whitespace-pre-wrap break-words text-muted-foreground scrollbar-sleek"
        >
          {block.output}
        </pre>
      )
    case 'image-ref':
      return (
        <div key={key} className="text-xs italic text-muted-foreground">
          {block.alt
            ? t('bots.workerArchive.imageOmittedAlt', '[Image omitted: {{alt}}]', {
                alt: block.alt
              })
            : t('bots.workerArchive.imageOmitted', '[Image omitted]')}
        </div>
      )
    case 'subagent-group':
    case 'subagent':
    case 'background-task':
      return (
        <div key={key} className="text-xs text-muted-foreground">
          {t('bots.workerArchive.activityBlock', '[{{type}}]', { type: block.type })}
        </div>
      )
  }
}

function withOccurrenceKeys<T>(
  items: readonly T[],
  baseOf: (item: T) => string
): { item: T; key: string }[] {
  const seen = new Map<string, number>()
  return items.map((item) => {
    const base = baseOf(item)
    const count = (seen.get(base) ?? 0) + 1
    seen.set(base, count)
    return { item, key: count === 1 ? base : `${base}#${count}` }
  })
}

function MessageRow({
  message,
  locale
}: {
  message: NativeChatMessage
  locale: string
}): React.JSX.Element {
  const t = useTranslate()
  const roleLabel =
    message.role === 'user'
      ? t('bots.workerArchive.roleUser', 'User')
      : message.role === 'assistant'
        ? t('bots.workerArchive.roleAssistant', 'Assistant')
        : message.role === 'reasoning'
          ? t('bots.workerArchive.roleReasoning', 'Reasoning')
          : message.role === 'tool'
            ? t('bots.workerArchive.roleTool', 'Tool')
            : t('bots.workerArchive.roleSystem', 'System')
  const timestamp = formatTimestamp(message.timestamp, locale)
  return (
    <div className="flex flex-col gap-1.5 rounded-md border border-border bg-background px-3 py-2.5">
      <div className="flex items-center justify-between gap-2 text-2xs text-muted-foreground">
        <span className="font-semibold uppercase tracking-wider text-foreground/80">
          {roleLabel}
        </span>
        {timestamp ? <span className="tabular-nums">{timestamp}</span> : null}
      </div>
      <div className="flex flex-col gap-1.5">
        {withOccurrenceKeys(message.blocks, (block) => `${message.id}:${blockKeyBase(block)}`).map(
          ({ item, key }) => renderBlock(item, key, t)
        )}
      </div>
    </div>
  )
}

function StatusBanner({
  tone,
  title,
  warnings
}: {
  tone: 'warning' | 'muted'
  title: string
  warnings?: readonly string[]
}): React.JSX.Element {
  const uniqueWarnings = warnings ? [...new Set(warnings.filter(Boolean))] : []
  return (
    <div
      className={
        tone === 'warning'
          ? 'flex flex-col gap-1 rounded-md border border-border bg-muted/50 px-3 py-2 text-xs text-foreground'
          : 'flex flex-col gap-1 rounded-md border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground'
      }
    >
      <div className="flex items-center gap-1.5 font-medium">
        <AlertTriangle className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        <span>{title}</span>
      </div>
      {uniqueWarnings.length > 0 ? (
        <ul className="list-disc space-y-0.5 pl-5 text-2xs text-muted-foreground">
          {uniqueWarnings.map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}

function AttemptMeta({
  request,
  attempt
}: {
  request: BotWorkerArchiveModalRequest
  attempt: BotWorkerArchiveAttempt | null
}): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()
  const branch = attempt?.branch ?? request.branch
  const worktreeId = attempt?.worktreeId ?? request.worktreeId
  const settledAt = formatTimestamp(attempt?.settledAt ?? null, locale)
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-2xs text-muted-foreground">
      <Badge variant="outline">
        <Archive className="size-3" aria-hidden />
        {t('bots.workerArchive.readOnly', 'Read-only')}
      </Badge>
      <code className="rounded-full bg-secondary px-2 py-0.5 font-mono text-2xs text-secondary-foreground">
        {request.dispatchId}
      </code>
      {branch ? (
        <span className="truncate font-mono" title={branch}>
          {branch}
        </span>
      ) : null}
      {attempt?.provider ? <span>· {attempt.provider}</span> : null}
      {attempt?.workerState ? <span>· {attempt.workerState}</span> : null}
      {settledAt ? <span className="tabular-nums">· {settledAt}</span> : null}
      {worktreeId ? (
        <span className="truncate text-muted-foreground/80">
          · {t('bots.workerArchive.worktreeRemoved', 'Worktree removed')}
        </span>
      ) : null}
    </div>
  )
}

export function BotWorkerArchivePreviewBody({
  request,
  state,
  loadingMore = false,
  onLoadMore
}: {
  request: BotWorkerArchiveModalRequest
  state: ArchivePreviewState
  loadingMore?: boolean
  onLoadMore?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()
  if (state.kind === 'loading') {
    return (
      <div className="flex flex-1 items-center justify-center gap-2 py-12 text-xs text-muted-foreground">
        <Loader2 className="size-4 animate-spin" aria-hidden />
        <span>{t('bots.workerArchive.loading', 'Loading archived conversation…')}</span>
      </div>
    )
  }
  if (state.kind === 'error') {
    return (
      <div className="flex flex-1 flex-col gap-3 py-4">
        <StatusBanner tone="warning" title={state.message} />
      </div>
    )
  }
  const { result } = state
  if (result.status === 'unavailable') {
    return (
      <div className="flex flex-1 flex-col gap-3 py-4">
        <StatusBanner
          tone="muted"
          title={
            result.reason === 'chat_deleted'
              ? t('bots.workerArchive.chatDeleted', 'This worker conversation was deleted.')
              : result.reason === 'not_found_or_expired'
                ? t(
                    'bots.workerArchive.notFoundOrExpired',
                    'This worker record is unavailable or was removed under retention.'
                  )
                : result.message
          }
        />
      </div>
    )
  }
  if (result.status === 'terminal-only') {
    return (
      <div className="flex min-h-0 flex-1 flex-col gap-3">
        <StatusBanner
          tone="warning"
          title={
            result.completeness === 'clipped'
              ? t(
                  'bots.workerArchive.terminalOnlyClipped',
                  'Terminal output only (clipped) — no structured transcript was available.'
                )
              : t(
                  'bots.workerArchive.terminalOnlyPartial',
                  'Terminal output only (partial) — no structured transcript was available.'
                )
          }
          warnings={result.warnings}
        />
        <div className="scrollbar-sleek min-h-0 flex-1 overflow-y-auto rounded-md border border-border bg-muted/20 p-3">
          <div className="mb-2 flex items-center gap-1.5 text-2xs font-medium text-muted-foreground">
            <Terminal className="size-3.5" aria-hidden />
            <span>{t('bots.workerArchive.terminalOutput', 'Saved terminal output')}</span>
          </div>
          {result.lines.length > 0 || result.draft ? (
            <pre className="font-mono text-xs leading-relaxed whitespace-pre-wrap break-words text-foreground">
              {result.lines.join('\n')}
              {result.draft ? `\n${result.draft}` : ''}
            </pre>
          ) : (
            <p className="text-xs text-muted-foreground">
              {t('bots.workerArchive.emptyTerminal', 'No terminal lines were captured.')}
            </p>
          )}
        </div>
        {result.hasMore && onLoadMore ? (
          <div className="flex justify-center">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={loadingMore}
              onClick={onLoadMore}
            >
              {loadingMore ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : null}
              {t('bots.workerArchive.loadMoreLines', 'Load more lines')}
            </Button>
          </div>
        ) : null}
      </div>
    )
  }
  const bannerTitle =
    result.completeness === 'clipped'
      ? t(
          'bots.workerArchive.clippedTranscript',
          'Clipped archived transcript — some content was truncated.'
        )
      : result.completeness === 'partial'
        ? t(
            'bots.workerArchive.partialTranscript',
            'Partial archived transcript — older messages were omitted.'
          )
        : null
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      {bannerTitle || result.warnings.length > 0 ? (
        <StatusBanner
          tone={result.completeness === 'complete' ? 'muted' : 'warning'}
          title={bannerTitle ?? t('bots.workerArchive.transcriptNotices', 'Archive notes')}
          warnings={result.warnings}
        />
      ) : null}
      <div className="scrollbar-sleek min-h-0 flex-1 overflow-y-auto pr-1">
        {result.messages.length > 0 ? (
          <div className="flex flex-col gap-2">
            {withOccurrenceKeys(result.messages, (message) => message.id).map(({ item, key }) => (
              <MessageRow key={key} message={item} locale={locale} />
            ))}
          </div>
        ) : (
          <p className="py-8 text-center text-xs text-muted-foreground">
            {t('bots.workerArchive.emptyTranscript', 'No messages were recorded in this archive.')}
          </p>
        )}
      </div>
      <span className="sr-only" data-dispatch-id={request.dispatchId} />
    </div>
  )
}

/** Read-only dialog showing an archived worker conversation for a single bot dispatch. */
export default function BotWorkerArchiveDialog(): React.JSX.Element | null {
  const t = useTranslate()
  const modalData = useAppStoreKey('modalData')
  const closeModal = appStoreActions.closeModal
  const request = readBotWorkerArchiveModalRequest(modalData)
  const requestBotId = request?.botId ?? null
  const requestDispatchId = request?.dispatchId ?? null
  const requestHostId = request?.hostId ?? null
  const requestExpectedHostId = request?.expectedHostId ?? null
  const [state, setState] = useState<ArchivePreviewState>({ kind: 'loading' })
  const [loadingMore, setLoadingMore] = useState(false)

  useEffect(() => {
    if (!requestBotId || !requestDispatchId || !requestHostId) {
      return
    }
    let cancelled = false
    setState({ kind: 'loading' })
    setLoadingMore(false)
    const target = ipcOrRuntimeTargetForHostId(requestHostId) ?? { kind: 'local' as const }
    void callRuntimeRpc<BotWorkerArchiveReadResult>(target, BOT_WORKER_ARCHIVE_READ_METHOD, {
      botId: requestBotId,
      dispatchId: requestDispatchId,
      ...(requestExpectedHostId ? { expectedHostId: requestExpectedHostId } : {})
    })
      .then((result) => {
        if (!cancelled) {
          setState({ kind: 'loaded', result })
        }
      })
      .catch(() => {
        if (!cancelled) {
          setState({ kind: 'error', message: unavailableArchiveMessage('unavailable') })
        }
      })
    return () => {
      cancelled = true
    }
  }, [requestBotId, requestDispatchId, requestHostId, requestExpectedHostId])

  const loadMoreLines = useCallback(() => {
    if (
      !request ||
      state.kind !== 'loaded' ||
      state.result.status !== 'terminal-only' ||
      !state.result.hasMore ||
      state.result.cursor === null
    ) {
      return
    }
    const previous = state.result
    const target = ipcOrRuntimeTargetForHostId(request.hostId) ?? { kind: 'local' as const }
    setLoadingMore(true)
    void callRuntimeRpc<BotWorkerArchiveReadResult>(target, BOT_WORKER_ARCHIVE_READ_METHOD, {
      botId: request.botId,
      dispatchId: request.dispatchId,
      ...(request.expectedHostId ? { expectedHostId: request.expectedHostId } : {}),
      source: 'terminal',
      cursor: previous.cursor
    })
      .then((next) => {
        if (next.status === 'terminal-only') {
          setState({
            kind: 'loaded',
            result: {
              ...next,
              lines: [...previous.lines, ...next.lines],
              draft: previous.draft ?? next.draft,
              truncated: previous.truncated || next.truncated,
              clipping: [...new Set([...previous.clipping, ...next.clipping])],
              warnings: [...new Set([...previous.warnings, ...next.warnings])]
            }
          })
        } else if (next.status === 'unavailable') {
          setState({ kind: 'loaded', result: next })
        }
      })
      .catch(() => {
        setState({ kind: 'error', message: unavailableArchiveMessage('unavailable') })
      })
      .finally(() => {
        setLoadingMore(false)
      })
  }, [request, state])

  if (!request) {
    return null
  }
  const attempt = state.kind === 'loaded' ? state.result.attempt : null
  const title = attempt?.title ?? request.title

  return (
    <Dialog open onOpenChange={(open) => !open && closeModal()}>
      <DialogContent
        surface="panel"
        className="flex h-[min(640px,calc(100vh-4rem))] flex-col overflow-hidden sm:max-w-[680px]"
        aria-describedby={undefined}
      >
        <div className="flex min-h-0 flex-1 flex-col gap-3 p-6 pb-4">
          <DialogHeader className="shrink-0">
            <DialogTitle>
              <span className="block truncate">{title}</span>
            </DialogTitle>
            <DialogDescription asChild>
              <div>
                <AttemptMeta request={request} attempt={attempt} />
              </div>
            </DialogDescription>
          </DialogHeader>
          <BotWorkerArchivePreviewBody
            request={request}
            state={state}
            loadingMore={loadingMore}
            onLoadMore={loadMoreLines}
          />
        </div>
        <DialogFooter variant="bar" className="shrink-0 items-center">
          <span className="mr-auto self-center text-2xs text-muted-foreground">
            {t(
              'bots.workerArchive.footerNote',
              'Preview only. No worktree is recreated and no worker is restarted.'
            )}
          </span>
          <Button type="button" variant="ghost" size="sm" onClick={closeModal}>
            {t('auto.components.ui.dialog.f26c4baeda', 'Close')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

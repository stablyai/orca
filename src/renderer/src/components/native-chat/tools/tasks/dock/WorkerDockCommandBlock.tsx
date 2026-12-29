import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Check, Copy, X } from 'lucide-react'
import type { AgentChildWorkView } from '#shared/agent-status/child-work/agent-status-child-work-view'
import type { NativeChatBackgroundTaskBlock } from '#shared/native-chat/native-chat-types'
import { formatNativeChatDuration } from '#shared/native-chat/transcript/turns/native-chat-turn-status'
import { DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { readSharedNow, useNow } from '@/lib/window-activity/use-now'
import type { WorkerDockRowView } from './WorkerDockRow'
import type { WorkerDockCommandCopyResult } from './use-worker-dock-command-detail'
import {
  commandStatusLabel,
  findLiveCommandView,
  isLiveCommandRunning,
  resolveCommandDialogTitle,
  resolveCommandExtras,
  resolveCommandPreviewFallback,
  resolveCommandStatus,
  splitCommandHyphenatedTokens,
  type HistoryCommand
} from './worker-dock-command-dialog'

const SURFACE = 'min-w-0 rounded-lg bg-foreground/[0.035] dark:bg-foreground/[0.06]'

const FailedMark = () => (
  <span
    aria-hidden="true"
    className="mr-1.5 inline-flex size-2.5 shrink-0 items-center justify-center rounded-full bg-destructive text-dialog-surface"
  >
    <X className="size-2" strokeWidth={4} />
  </span>
)

function ScrollableMonoBox({
  text,
  regionLabel,
  preserveFlags = false,
  preRef,
  className
}: {
  text: string
  regionLabel: string
  preserveFlags?: boolean
  preRef?: React.RefObject<HTMLPreElement | null>
  className?: string
}): React.JSX.Element {
  const internalRef = useRef<HTMLPreElement>(null)
  const scroller = preRef ?? internalRef
  const [overflows, setOverflows] = useState(false)
  const [focused, setFocused] = useState(false)
  useLayoutEffect(() => {
    const element = scroller.current
    if (!element) {
      return
    }
    const measure = () => setOverflows(element.scrollHeight > element.clientHeight + 1)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [scroller, text])
  const tokens = useMemo(
    () => (preserveFlags ? splitCommandHyphenatedTokens(text) : null),
    [preserveFlags, text]
  )
  const focusable = overflows || focused
  return (
    <div
      className={cn(
        SURFACE,
        'has-[>pre:focus-visible]:outline-2 has-[>pre:focus-visible]:-outline-offset-2 has-[>pre:focus-visible]:outline-foreground'
      )}
    >
      <pre
        ref={scroller}
        tabIndex={focusable ? 0 : undefined}
        role={focusable ? 'region' : undefined}
        aria-label={focusable ? regionLabel : undefined}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        className={cn(
          'max-h-[min(40vh,320px)] overflow-y-auto p-3 text-left font-mono text-xs leading-[1.6] whitespace-pre-wrap text-foreground select-text [overflow-wrap:anywhere] [tab-size:4] scrollbar-sleek focus-visible:outline-none',
          className
        )}
      >
        {tokens
          ? tokens.map((tok) =>
              tok.wrap ? (
                <span
                  key={tok.offset}
                  className="inline-block max-w-full align-top whitespace-pre-wrap [overflow-wrap:anywhere]"
                >
                  {tok.text}
                </span>
              ) : (
                tok.text
              )
            )
          : text}
      </pre>
    </div>
  )
}

/** Name first command dialog body: title, live status/time + Copy/Preview, command box and output. */
export function WorkerDockCommandBlock({
  held,
  childViews,
  block,
  historyCmd,
  initialHistoryDone,
  command,
  onScanSettled
}: {
  held: WorkerDockRowView
  childViews?: readonly AgentChildWorkView[]
  block: NativeChatBackgroundTaskBlock | null
  historyCmd: HistoryCommand | null
  initialHistoryDone: boolean
  command: {
    exact: string | null
    loading: boolean
    copy: () => Promise<WorkerDockCommandCopyResult>
  }
  onScanSettled: (skipLaunch: boolean, isCancelled: () => boolean) => Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  const scroller = useRef<HTMLPreElement>(null)
  const root = useRef<HTMLDivElement>(null)
  const liveView = findLiveCommandView(childViews, held)
  const [initialViewDesc] = useState(() => liveView?.description)
  const liveRunning =
    childViews !== undefined
      ? isLiveCommandRunning(liveView)
      : held.state === 'running' || held.state === 'starting' || held.state === 'stopping'
  const [openedRunning] = useState(() => liveRunning)
  const [frozenSec, setFrozenSec] = useState<number | null>(null)
  const [completionChecked, setCompletionChecked] = useState(false)
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle')
  const [copyNotice, setCopyNotice] = useState<{ id: number; text: string } | null>(null)
  const reset = useRef<number | null>(null)
  const mounted = useRef(true)
  const completionRef = useRef<'idle' | 'running' | 'done'>('idle')
  const noticeSeq = useRef(0)
  const startedAt = liveView
    ? liveView.invocation.generation > 1
      ? null
      : liveView.firstObservedAt
    : held.startedAt
  const now = useNow(1_000, liveRunning && startedAt !== null)
  const viewDesc = liveView?.description ?? initialViewDesc
  const historyText = historyCmd?.text ?? null
  const displayText = command.exact ?? historyText ?? resolveCommandPreviewFallback(viewDesc)
  const loading =
    command.exact === null && (command.loading || (historyText === null && !initialHistoryDone))
  const exact =
    !loading && (command.exact !== null || (historyCmd?.copyable === true && historyText !== null))
  const hadExact = useRef(exact)
  // Only a withdrawal of the exact command moves focus, and only from a stop it took away: Copy
  // itself (focus is left on the page or the bare dialog), or the scroll area when the preview that
  // replaced the text fits and so is no longer a tab stop. A scroll area that still scrolls keeps
  // focus, and a resize alone never moves it. This runs before the overflow state re-measures, so
  // it measures the new text directly.
  useLayoutEffect(() => {
    const withdrawn = hadExact.current && !exact
    hadExact.current = exact
    const dialog = withdrawn ? root.current?.closest<HTMLElement>('[role="dialog"]') : null
    if (!dialog) {
      return
    }
    const block = scroller.current
    const active = document.activeElement
    const copyHadFocus = !active || active === document.body || active === dialog
    const blockStopGone =
      block !== null && active === block && block.scrollHeight <= block.clientHeight + 1
    if (copyHadFocus || blockStopGone) {
      dialog.querySelector<HTMLElement>('[data-slot="dialog-close"]')?.focus()
    }
  }, [exact])
  const hasLoadedCmd = useLatestHandler(() => command.exact !== null || historyText !== null)
  const getFrozen = useLatestHandler(() =>
    startedAt === null
      ? null
      : Math.max(0, ((liveView?.settledAt ?? readSharedNow(1_000)) - startedAt) / 1000)
  )
  // Single-flight bounded completion lookup when a running command leaves or settles while open.
  useEffect(() => {
    if (!openedRunning || liveRunning || completionRef.current !== 'idle') {
      return
    }
    completionRef.current = 'running'
    setFrozenSec((cur) => cur ?? getFrozen())
    let cancelled = false
    void onScanSettled(hasLoadedCmd(), () => cancelled)
      .catch(() => {})
      .finally(() => {
        if (!cancelled) {
          completionRef.current = 'done'
          setCompletionChecked(true)
        }
      })
    return () => {
      cancelled = true
      if (completionRef.current === 'running') {
        completionRef.current = 'idle'
      }
    }
  }, [getFrozen, hasLoadedCmd, liveRunning, onScanSettled, openedRunning])
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      if (reset.current !== null) {
        window.clearTimeout(reset.current)
      }
    }
  }, [])
  const copy = useCallback(async () => {
    let outcome: WorkerDockCommandCopyResult = 'revoked'
    if (command.exact !== null) {
      outcome = await command.copy()
    } else if (historyCmd?.copyable && historyCmd.text !== null) {
      try {
        await window.api.ui.writeClipboardText(historyCmd.text)
        outcome = 'copied'
      } catch {
        outcome = 'failed'
      }
    }
    if (!mounted.current) {
      return
    }
    if (reset.current !== null) {
      window.clearTimeout(reset.current)
      reset.current = null
    }
    if (outcome === 'revoked') {
      setCopyState('idle')
      return
    }
    const next = outcome === 'copied' ? 'copied' : 'failed'
    setCopyState(next)
    noticeSeq.current += 1
    setCopyNotice({
      id: noticeSeq.current,
      text:
        next === 'copied'
          ? t('components.native-chat.copyMessage.copied', 'Copied')
          : t('components.native-chat.workerDock.copyFailed', "Couldn't copy")
    })
    reset.current = window.setTimeout(
      () => {
        reset.current = null
        setCopyState('idle')
      },
      next === 'copied' ? 1500 : 3000
    )
  }, [command, historyCmd, t])
  const status = resolveCommandStatus(
    liveRunning,
    openedRunning,
    childViews !== undefined,
    completionChecked,
    block,
    liveView,
    held
  )
  const statusWord = commandStatusLabel(status, t)
  const settledNotice =
    openedRunning && status !== 'running' && status !== 'settling' ? statusWord : null
  const extras = resolveCommandExtras(block, held.reason, t)
  const durationSec = liveRunning
    ? startedAt !== null
      ? Math.max(0, (now - startedAt) / 1000)
      : null
    : liveView?.settledAt !== undefined && startedAt !== null
      ? Math.max(0, (liveView.settledAt - startedAt) / 1000)
      : frozenSec
  const durationText =
    status === 'unavailable'
      ? null
      : (!liveRunning && extras.duration) ||
        (durationSec !== null ? formatNativeChatDuration(durationSec, t) : null)
  const copied = copyState === 'copied'
  const copyWord = t('components.native-chat.workerDock.copy', 'Copy')
  const copiedWord = t('components.native-chat.copyMessage.copied', 'Copied')
  const label = copied
    ? copiedWord
    : t('components.native-chat.workerDock.copyCommand', 'Copy command')
  const outputLabel = t('components.native-chat.workerDock.output', 'Output')
  const exitLabel =
    extras.exitCode !== null
      ? t('components.native-chat.tool.exitCode', 'exit {{value0}}', { value0: extras.exitCode })
      : null
  const outputHeading = exitLabel ? `${outputLabel} · ${exitLabel}` : outputLabel
  return (
    <>
      <DialogHeader className="gap-1">
        <DialogTitle>
          {resolveCommandDialogTitle(
            historyCmd?.description ?? null,
            viewDesc,
            command.exact ?? historyText,
            t('components.native-chat.workerDock.command', 'Command')
          )}
        </DialogTitle>
        <div className="flex min-h-6 items-center justify-between gap-3">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1 text-xs leading-[18px] text-foreground/80 tabular-nums">
            {copyState === 'failed' ? (
              <span className="inline-flex items-center whitespace-nowrap text-foreground">
                <FailedMark />
                {t('components.native-chat.workerDock.copyFailed', "Couldn't copy")}
              </span>
            ) : (
              <>
                {statusWord ? (
                  <span className="inline-flex items-center whitespace-nowrap">
                    {status === 'failed' ? <FailedMark /> : null}
                    {statusWord}
                    {durationText ? ' ·' : ''}
                  </span>
                ) : null}
                {durationText ? <span className="whitespace-nowrap">{durationText}</span> : null}
              </>
            )}
          </div>
          {loading || exact ? (
            <button
              type="button"
              disabled={loading}
              onClick={() => void copy()}
              aria-label={label}
              title={label}
              className="grid h-6 shrink-0 items-center rounded-md border border-input bg-background px-[7px] text-xs leading-none font-medium whitespace-nowrap text-foreground transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-foreground disabled:cursor-default disabled:opacity-50 @max-[330px]/cmd-dialog:w-6 @max-[330px]/cmd-dialog:justify-center @max-[330px]/cmd-dialog:px-0"
            >
              <span
                aria-hidden="true"
                className={cn(
                  'col-start-1 row-start-1 inline-flex items-center justify-center gap-1',
                  copied && 'invisible'
                )}
              >
                <Copy className="size-3 @max-[330px]/cmd-dialog:size-3.5" />
                <span className="@max-[330px]/cmd-dialog:hidden">{copyWord}</span>
              </span>
              <span
                aria-hidden="true"
                className={cn(
                  'col-start-1 row-start-1 inline-flex items-center justify-center gap-1',
                  !copied && 'invisible'
                )}
              >
                <Check className="size-3 text-status-success @max-[330px]/cmd-dialog:size-3.5" />
                <span className="@max-[330px]/cmd-dialog:hidden">{copiedWord}</span>
              </span>
            </button>
          ) : !loading && displayText !== null ? (
            <span className="shrink-0 text-xs leading-6 text-foreground/80">
              {t('components.native-chat.workerDock.preview', 'Preview')}
            </span>
          ) : null}
        </div>
      </DialogHeader>
      <div ref={root} className="min-w-0" data-worker-dock-command="">
        {loading ? (
          <div className={SURFACE}>
            <div
              role="status"
              aria-label={t('components.native-chat.workerDock.loadingCommand', 'Loading command')}
              className="grid gap-[9px] px-3 py-[17px]"
            >
              <span className="block h-2.5 w-[92%] rounded bg-foreground/10" />
              <span className="block h-2.5 w-[78%] rounded bg-foreground/10" />
              <span className="block h-2.5 w-[46%] rounded bg-foreground/10" />
            </div>
          </div>
        ) : displayText === null ? (
          <div className={SURFACE}>
            <p className="p-3 text-xs leading-[19px] text-foreground/80">
              {t('components.native-chat.workerDock.commandUnavailable', 'Command unavailable')}
            </p>
          </div>
        ) : (
          <ScrollableMonoBox
            text={displayText}
            regionLabel={t('components.native-chat.workerDock.command', 'Command')}
            preserveFlags
            preRef={scroller}
          />
        )}
      </div>
      {extras.reason || extras.output !== null || extras.outputFile ? (
        <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2">
          {extras.reason ? (
            <p className="text-xs leading-[18px] whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]">
              {extras.reason}
            </p>
          ) : null}
          {extras.output !== null ? (
            <div className="grid min-w-0 gap-1">
              <div className="text-xs leading-[18px] text-foreground/80">{outputHeading}</div>
              <ScrollableMonoBox
                text={extras.output}
                regionLabel={outputLabel}
                className="max-h-[140px]"
              />
            </div>
          ) : null}
          {extras.outputFile ? (
            <p className="font-mono text-xs leading-[18px] text-foreground/80 select-text [overflow-wrap:anywhere]">
              {extras.outputFile}
            </p>
          ) : null}
        </div>
      ) : null}
      <div className="sr-only" aria-live="polite">
        {settledNotice}
      </div>
      <div className="sr-only" aria-live="polite">
        {copyNotice ? <span key={copyNotice.id}>{copyNotice.text}</span> : null}
      </div>
    </>
  )
}

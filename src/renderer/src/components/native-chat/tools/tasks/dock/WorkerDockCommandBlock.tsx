import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Check, Copy } from 'lucide-react'
import { DialogTitle } from '@/components/ui/dialog'
import { cn } from '@/lib/class-names'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { sayBackgroundTaskTranslated } from '@/lib/agent-status/presentation/background-task-words-text'
import { useNow } from '@/lib/window-activity/use-now'
import type { AgentChildWorkView } from '#shared/agent-status/child-work/agent-status-child-work-view'
import { PRIMARY_COMMAND_PREFIX } from '#shared/agent-session/view/structured-session-foreground-commands'
import type { NativeChatBackgroundTaskBlock } from '#shared/native-chat/native-chat-types'
import { isSettledBackgroundTaskState } from '#shared/native-chat/input/task-lists/native-chat-background-task-row'
import { nativeChatLooksLikeCommand } from '#shared/native-chat/tools/native-chat-tidy-command'
import { unwrapLoginShellCommand } from '#shared/native-chat/tools/native-chat-tool-preview-prefix'
import { nativeChatBackgroundTaskRun } from '#shared/native-chat/transcript/turns/native-chat-background-task-run'
import { formatNativeChatDuration } from '#shared/native-chat/transcript/turns/native-chat-turn-status'
import type { WorkerDockRowView } from './WorkerDockRow'
import { WorkerDockGlyph } from './WorkerDockGlyph'
import type { useWorkerDockCommandDetail } from './use-worker-dock-command-detail'
import { workflowStateWord } from './worker-dock-workflow-words'

type CommandState = 'running' | 'done' | 'failed' | 'stopped' | 'unavailable'
type CopyState = { kind: 'idle' | 'copied' | 'failed'; seq: number }
const SURFACE = 'min-w-0 rounded-lg bg-foreground/[0.035] dark:bg-foreground/[0.06]'
const PRE_BOX =
  'flex min-w-0 items-start rounded-lg bg-foreground/[0.035] dark:bg-foreground/[0.06] has-[>pre:focus-visible]:outline-2 has-[>pre:focus-visible]:-outline-offset-2 has-[>pre:focus-visible]:outline-foreground'
const PRE_CLS =
  'max-h-[min(40vh,320px)] min-w-0 flex-1 overflow-y-auto px-3 py-2.5 text-left font-mono text-chat-code leading-[1.6] whitespace-pre-wrap text-foreground select-text [overflow-wrap:anywhere] [tab-size:4] scrollbar-sleek focus-visible:outline-none'
const COPY_BTN =
  'mt-2 mr-1.5 mb-1 ml-1 flex size-6 shrink-0 items-center justify-center rounded-md text-(--notice-description) transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-foreground'
const REASON_CLS = 'text-xs leading-4.5 whitespace-pre-wrap [overflow-wrap:anywhere]'
const collapse = (text: string): string => text.replace(/\s+/g, ' ').trim()

type CommandBlockProps = {
  held: WorkerDockRowView
  childViews?: readonly AgentChildWorkView[]
  block: NativeChatBackgroundTaskBlock | null
  launchCommand: string | null
  launchDescription: string | null
  command: ReturnType<typeof useWorkerDockCommandDetail>
}

/** Status-below command card: title, status/time, command well with Copy gutter, and output. */
export function WorkerDockCommandBlock(props: CommandBlockProps): React.JSX.Element {
  const t = useTranslate()
  const scroller = useRef<HTMLPreElement>(null)
  const [copyState, setCopyState] = useState<CopyState>({ kind: 'idle', seq: 0 })
  const reset = useRef<number | null>(null)
  const mounted = useRef(true)
  const root = useRef<HTMLDivElement>(null)
  const { command } = props
  const loading = command.exact === null && command.loading
  const exact = command.exact !== null && !command.loading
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
    let kind: 'copied' | 'revoked' | 'failed' = 'failed'
    try {
      kind = (await command.copy()) ? 'copied' : 'revoked'
    } catch {
      // Clipboard write rejected; surface copy failure.
    }
    if (!mounted.current) {
      return
    }
    if (reset.current !== null) {
      window.clearTimeout(reset.current)
    }
    if (kind === 'revoked') {
      setCopyState((p) => ({ kind: 'idle', seq: p.seq }))
      return
    }
    setCopyState((p) => ({ kind, seq: p.seq + 1 }))
    reset.current = window.setTimeout(
      () => setCopyState((p) => ({ kind: 'idle', seq: p.seq })),
      kind === 'copied' ? 1500 : 3000
    )
  }, [command])
  const { liveView, liveRunning } = readLiveCommand(props.held, props.childViews)
  const [initialDesc] = useState(() => liveView?.description)
  const [openedRunning] = useState(() => liveRunning)
  const view = deriveCommandView(props, liveView, initialDesc, liveRunning, openedRunning, t)
  const copied = copyState.kind === 'copied'
  const copiedWord = t('components.native-chat.copyMessage.copied', 'Copied')
  const copyFailedWord = t('components.native-chat.workerDock.copyFailed', "Couldn't copy")
  const copyLabel = copied
    ? copiedWord
    : t('components.native-chat.workerDock.copyCommand', 'Copy command')
  const preview = !loading && !exact && view.text !== null
  return (
    <>
      <div className="flex min-w-0 flex-col gap-0.5 text-left">
        <div className="pr-8">
          <DialogTitle size="compact">{view.title}</DialogTitle>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-xs leading-4 text-(--notice-description) tabular-nums">
          {copyState.kind === 'failed' ? (
            <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-destructive">
              <WorkerDockGlyph glyph="failed" />
              {copyFailedWord}
            </span>
          ) : (
            <CommandStatusMeta view={view} running={liveRunning} preview={preview} />
          )}
        </div>
      </div>
      <div ref={root} className="min-w-0" data-worker-dock-command="">
        {loading ? (
          <div
            role="status"
            aria-label={t('components.native-chat.workerDock.loadingCommand', 'Loading command')}
            className={cn(SURFACE, 'grid gap-2 px-3 py-3.5')}
          >
            <span className="h-3 w-full rounded bg-foreground/10" />
            <span className="h-3 w-[55%] rounded bg-foreground/10" />
          </div>
        ) : view.text === null ? (
          <p className={cn(SURFACE, 'px-3 py-2.5 text-xs leading-4.5 text-(--notice-description)')}>
            {t('components.native-chat.workerDock.commandUnavailable', 'Command unavailable')}
          </p>
        ) : (
          <ScrollablePre
            text={view.text}
            regionLabel={t('components.native-chat.workerDock.command', 'Command')}
            preRef={scroller}
            gutter={
              exact ? (
                <button
                  type="button"
                  onClick={() => void copy()}
                  aria-label={copyLabel}
                  title={copyLabel}
                  className={cn(COPY_BTN, copied && 'text-status-success')}
                >
                  {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                </button>
              ) : null
            }
          />
        )}
      </div>
      <CommandOutputSection view={view} reason={props.held.reason} />
      <div className="sr-only" aria-live="polite">
        {copyState.kind !== 'idle' && (
          <span key={copyState.seq}>{copied ? copiedWord : copyFailedWord}</span>
        )}
        {openedRunning && !liveRunning && <span>{view.statusWord}</span>}
      </div>
    </>
  )
}

function readLiveCommand(held: WorkerDockRowView, childViews?: readonly AgentChildWorkView[]) {
  const tuple = held.commandDetail
  const liveView = childViews?.find((v) =>
    tuple
      ? v.id === tuple.childWorkId &&
        v.invocation.invocationId === tuple.invocationId &&
        v.invocation.generation === tuple.generation
      : Boolean(held.providerId) && v.kind === 'command' && v.providerId === held.providerId
  )
  return {
    liveView,
    liveRunning: childViews
      ? liveView?.membership === 'live' && !isSettledBackgroundTaskState(liveView.state)
      : held.state === 'running' || held.state === 'starting' || held.state === 'stopping'
  }
}

const settledState = (s?: string | null): CommandState | undefined =>
  s === 'done' || s === 'succeeded'
    ? 'done'
    : s === 'blocked' || s === 'failed'
      ? 'failed'
      : s === 'idle' || s === 'cancelled'
        ? 'stopped'
        : undefined

function resolveCommandState(
  props: CommandBlockProps,
  view: AgentChildWorkView | undefined,
  running: boolean,
  openedRunning: boolean
): CommandState {
  if (running) {
    return 'running'
  }
  if (props.block && isSettledBackgroundTaskState(props.block.state)) {
    return settledState(props.block.state) ?? 'unavailable'
  }
  if (view && (view.membership === 'settled' || isSettledBackgroundTaskState(view.state))) {
    return settledState(view.outcome) ?? settledState(view.state) ?? 'unavailable'
  }
  if (openedRunning || props.childViews || props.block) {
    return 'unavailable'
  }
  const { state, ended } = props.held
  if (state === 'failed' || state === 'unexpected') {
    return 'failed'
  }
  return state === 'idle' || ended ? 'done' : 'unavailable'
}

function resolveTitleAndText(props: CommandBlockProps, rawDesc: string | undefined, t: Translate) {
  const desc = rawDesc ? collapse(rawDesc) : ''
  const descIsCmd =
    Boolean(desc) && !desc.startsWith(PRIMARY_COMMAND_PREFIX) && nativeChatLooksLikeCommand(desc)
  const loaded = props.command.exact ?? props.launchCommand
  const clean = desc.replace(/^`+|`+$/g, '').trim()
  const same =
    loaded !== null &&
    (clean === collapse(loaded) || clean === collapse(unwrapLoginShellCommand(loaded)))
  const title =
    props.launchDescription ??
    (clean && !desc.startsWith(PRIMARY_COMMAND_PREFIX) && !descIsCmd && !same
      ? desc
      : t('components.native-chat.workerDock.command', 'Command'))
  return { title, text: loaded ?? (rawDesc && descIsCmd ? rawDesc : null) }
}

function deriveCommandView(
  props: CommandBlockProps,
  liveView: AgentChildWorkView | undefined,
  initialDesc: string | undefined,
  liveRunning: boolean,
  openedRunning: boolean,
  t: Translate
) {
  const { title, text } = resolveTitleAndText(props, liveView?.description ?? initialDesc, t)
  const run = props.block
    ? nativeChatBackgroundTaskRun(props.block, sayBackgroundTaskTranslated, t)
    : null
  const baseState = resolveCommandState(props, liveView, liveRunning, openedRunning)
  const hasExit = baseState !== 'running' && baseState !== 'unavailable' && run?.exitCode != null
  const state: CommandState = !hasExit ? baseState : run.exitCode === 0 ? 'done' : 'failed'
  const statusWord = hasExit
    ? t('components.native-chat.tool.exitCode', 'exit {{value0}}', { value0: run.exitCode })
    : state === 'unavailable'
      ? t('components.native-chat.workerDock.unavailableState', 'Status unavailable')
      : workflowStateWord(t, state)
  const gen = liveView?.invocation.generation ?? 1
  const startedAt = gen > 1 ? null : (liveView?.firstObservedAt ?? props.held.startedAt)
  const showElapsed =
    state !== 'unavailable' &&
    (liveRunning ? startedAt !== null : Boolean(run?.duration) || startedAt !== null)
  const settledAt = liveView?.settledAt ?? null
  return { title, text, state, statusWord, startedAt, settledAt, run, showElapsed }
}

type CommandView = ReturnType<typeof deriveCommandView>

function CommandStatusMeta(p: { view: CommandView; running: boolean; preview: boolean }) {
  const t = useTranslate()
  const { view, running, preview } = p
  const glyph = view.state === 'stopped' || view.state === 'unavailable' ? 'queued' : view.state
  let elapsed: React.ReactNode = null
  if (view.showElapsed) {
    if (!running && view.run?.duration) {
      elapsed = view.run.duration
    } else if (view.startedAt !== null) {
      elapsed = <CommandElapsed start={view.startedAt} end={view.settledAt} running={running} />
    }
  }
  return (
    <>
      <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
        <WorkerDockGlyph glyph={glyph} />
        <span className={cn(view.state === 'failed' && 'text-destructive')}>{view.statusWord}</span>
      </span>
      {elapsed !== null && <span className="whitespace-nowrap">· {elapsed}</span>}
      {preview && (
        <span className="whitespace-nowrap">
          {`· ${t('components.native-chat.workerDock.preview', 'Preview')}`}
        </span>
      )}
    </>
  )
}

/** Isolated 1 Hz clock leaf so ticks never re-render the dialog or command body. */
function CommandElapsed(p: { start: number; end: number | null; running: boolean }) {
  const t = useTranslate()
  const now = useNow(1_000, p.running)
  const secs = Math.max(0, ((p.running ? now : (p.end ?? now)) - p.start) / 1000)
  return <>{formatNativeChatDuration(secs, t)}</>
}

function CommandOutputSection(p: { view: CommandView; reason: string | null }) {
  const t = useTranslate()
  const { run, state } = p.view
  const failed = state === 'failed'
  const reason = !run
    ? p.reason
    : run.commandOutput === null && run.exitCode === null
      ? run.sentence
      : null
  const out = run?.commandOutput ?? null
  const file = run?.output ?? null
  if (!reason && out === null && !file) {
    return null
  }
  const label = t('components.native-chat.workerDock.output', 'Output')
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {reason && (
        <p className={cn(REASON_CLS, failed ? 'text-destructive' : 'text-foreground')}>{reason}</p>
      )}
      {out !== null && (
        <div className="flex min-w-0 flex-col gap-1">
          <div className="text-xs leading-4 text-(--notice-description)">{label}</div>
          <ScrollablePre
            text={out}
            regionLabel={label}
            className={cn('max-h-36', failed && 'text-destructive')}
          />
        </div>
      )}
      {file && (
        <p className="font-mono text-xs leading-4 text-(--notice-description) select-text [overflow-wrap:anywhere]">
          {file}
        </p>
      )}
    </div>
  )
}

function ScrollablePre(p: {
  text: string
  regionLabel: string
  preRef?: React.RefObject<HTMLPreElement | null>
  gutter?: React.ReactNode
  className?: string
}) {
  const ownRef = useRef<HTMLPreElement>(null)
  const scroller = p.preRef ?? ownRef
  const [overflows, setOverflows] = useState(false)
  const [focused, setFocused] = useState(false)
  useLayoutEffect(() => {
    const el = scroller.current
    if (!el) {
      return
    }
    const measure = () => setOverflows(el.scrollHeight > el.clientHeight + 1)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [scroller, p.text])
  const focusable = overflows || focused
  return (
    <div className={PRE_BOX}>
      <pre
        ref={scroller}
        tabIndex={focusable ? 0 : undefined}
        role={focusable ? 'region' : undefined}
        aria-label={focusable ? p.regionLabel : undefined}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        className={cn(PRE_CLS, p.className)}
      >
        {p.text}
      </pre>
      {p.gutter}
    </div>
  )
}

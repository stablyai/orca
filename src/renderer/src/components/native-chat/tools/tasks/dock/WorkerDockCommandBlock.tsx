import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Check, Copy } from 'lucide-react'
import { DialogTitle } from '@/components/ui/dialog'
import { cn } from '@/lib/class-names'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { sayBackgroundTaskTranslated } from '@/lib/agent-status/presentation/background-task-words-text'
import { readSharedNow, useNow } from '@/lib/window-activity/use-now'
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
type TaskRun = ReturnType<typeof nativeChatBackgroundTaskRun>
type LiveState = { v?: AgentChildWorkView; running: boolean; tracked: boolean }
const SURFACE = 'min-w-0 rounded-lg bg-foreground/[0.035] dark:bg-foreground/[0.06]'
const PRE_BOX =
  'flex min-w-0 items-start rounded-lg bg-foreground/[0.035] dark:bg-foreground/[0.06] has-[>pre:focus-visible]:outline-2 has-[>pre:focus-visible]:-outline-offset-2 has-[>pre:focus-visible]:outline-foreground'
const PRE_CLS =
  'max-h-[min(40vh,320px)] min-w-0 flex-1 overflow-y-auto px-3 py-2.5 text-left font-mono text-chat-code leading-[1.6] whitespace-pre-wrap text-foreground select-text [overflow-wrap:anywhere] [tab-size:4] scrollbar-sleek focus-visible:outline-none'
const COPY_BTN =
  'mt-2 mr-1.5 mb-1 ml-1 flex size-6 shrink-0 items-center justify-center rounded-md text-(--notice-description) transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-foreground'
const REASON_CLS =
  'text-xs leading-4.5 whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]'
const FILE_CLS =
  'font-mono text-xs leading-4 text-(--notice-description) select-text [overflow-wrap:anywhere]'
const collapse = (text: string): string => text.replace(/\s+/g, ' ').trim()

type BlockProps = {
  held: WorkerDockRowView
  childViews?: readonly AgentChildWorkView[]
  block: NativeChatBackgroundTaskBlock | null
  launchCommand: string | null
  launchDescription: string | null
  historyLoading: boolean
  command: ReturnType<typeof useWorkerDockCommandDetail>
}

/** Status-below command card: title, status/time, command well with Copy gutter, and output. */
export function WorkerDockCommandBlock(props: BlockProps): React.JSX.Element {
  const t = useTranslate()
  const scroller = useRef<HTMLPreElement>(null)
  const root = useRef<HTMLDivElement>(null)
  const { command, block: taskBlock } = props
  const waitHistory = props.historyLoading && props.launchCommand === null
  const loading = command.exact === null && (command.loading || waitHistory)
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
  const { copyState, copy } = useCommandCopy(command.copy)
  const [openedTracked] = useState(() => Boolean(props.childViews || props.held.commandDetail))
  const live = readLiveCommand(props, openedTracked || props.childViews !== undefined)
  const [initialDesc] = useState(() => live.v?.description)
  const [openedRunning] = useState(() => live.running)
  const viewDesc = live.v?.description ?? initialDesc
  const loaded = command.exact ?? props.launchCommand
  const cmdWord = t('components.native-chat.workerDock.command', 'Command')
  const { title, text } = useMemo(
    () => resolveTitleAndText(props.launchDescription, viewDesc, loaded, cmdWord),
    [props.launchDescription, viewDesc, loaded, cmdWord]
  )
  const run = useMemo(
    () =>
      taskBlock ? nativeChatBackgroundTaskRun(taskBlock, sayBackgroundTaskTranslated, t) : null,
    [taskBlock, t]
  )
  const status = deriveCommandStatus(props, live, run, t)
  const copied = copyState.kind === 'copied'
  const copiedWord = t('components.native-chat.copyMessage.copied', 'Copied')
  const copyFailedWord = t('components.native-chat.workerDock.copyFailed', "Couldn't copy")
  const notice = copied ? copiedWord : copyFailedWord
  const copyLabel = copied
    ? copiedWord
    : t('components.native-chat.workerDock.copyCommand', 'Copy command')
  const preview =
    !loading && !exact && text !== null
      ? t('components.native-chat.workerDock.preview', 'Preview')
      : null
  const gutter = exact && (
    <button
      type="button"
      onClick={() => void copy()}
      aria-label={copyLabel}
      title={copyLabel}
      className={cn(COPY_BTN, copied && 'text-status-success')}
    >
      {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
    </button>
  )
  return (
    <>
      <div className="flex min-w-0 flex-col gap-0.5 text-left">
        <div className="pr-8">
          <DialogTitle size="compact">{title}</DialogTitle>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-xs leading-4 text-(--notice-description) tabular-nums">
          {copyState.kind === 'failed' ? (
            <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-foreground">
              <WorkerDockGlyph glyph="failed" />
              {copyFailedWord}
            </span>
          ) : (
            <CommandStatusMeta status={status} running={live.running} preview={preview} />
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
        ) : text === null ? (
          <p className={cn(SURFACE, 'px-3 py-2.5 text-xs leading-4.5 text-(--notice-description)')}>
            {t('components.native-chat.workerDock.commandUnavailable', 'Command unavailable')}
          </p>
        ) : (
          <ScrollablePre text={text} label={cmdWord} preRef={scroller} gutter={gutter} />
        )}
      </div>
      <CommandOutputSection run={run} reason={props.held.reason} />
      <div className="sr-only" aria-live="polite">
        {copyState.kind !== 'idle' && <span key={copyState.seq}>{notice}</span>}
        {openedRunning && !live.running && <span>{status.word}</span>}
      </div>
    </>
  )
}

function useCommandCopy(onCopy: () => Promise<boolean>) {
  const [copyState, setCopyState] = useState<CopyState>({ kind: 'idle', seq: 0 })
  const reset = useRef<number | null>(null)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      window.clearTimeout(reset.current ?? undefined)
    }
  }, [])
  const copy = useCallback(async () => {
    let kind: 'copied' | 'revoked' | 'failed' = 'failed'
    try {
      kind = (await onCopy()) ? 'copied' : 'revoked'
    } catch {
      // Clipboard write rejected.
    }
    if (!mounted.current) {
      return
    }
    window.clearTimeout(reset.current ?? undefined)
    const nextKind: CopyState['kind'] = kind === 'revoked' ? 'idle' : kind
    setCopyState((p) => ({ kind: nextKind, seq: p.seq + (nextKind === 'idle' ? 0 : 1) }))
    if (nextKind !== 'idle') {
      reset.current = window.setTimeout(
        () => setCopyState((p) => ({ kind: 'idle', seq: p.seq })),
        nextKind === 'copied' ? 1500 : 3000
      )
    }
  }, [onCopy])
  return { copyState, copy }
}

function readLiveCommand(p: BlockProps, tracked: boolean): LiveState {
  const { held, childViews: views } = p
  const tuple = held.commandDetail
  const v = views?.find((c) =>
    tuple
      ? c.id === tuple.childWorkId &&
        c.invocation.invocationId === tuple.invocationId &&
        c.invocation.generation === tuple.generation
      : Boolean(held.providerId) && c.kind === 'command' && c.providerId === held.providerId
  )
  const live = v?.membership === 'live' && !isSettledBackgroundTaskState(v.state)
  const legacy = held.state === 'running' || held.state === 'starting' || held.state === 'stopping'
  return { v, running: tracked ? Boolean(views && live) : legacy, tracked }
}

const settledState = (s?: string | null): CommandState | undefined =>
  s === 'done' || s === 'succeeded'
    ? 'done'
    : s === 'blocked' || s === 'failed'
      ? 'failed'
      : s === 'idle' || s === 'cancelled'
        ? 'stopped'
        : undefined

function resolveTitleAndText(
  launch: string | null,
  raw: string | undefined,
  loaded: string | null,
  fallback: string
) {
  if (launch && loaded !== null) {
    return { title: launch, text: loaded }
  }
  const desc = raw ? collapse(raw) : ''
  const primary = desc.startsWith(PRIMARY_COMMAND_PREFIX)
  const isCmd = Boolean(desc) && !primary && nativeChatLooksLikeCommand(desc)
  const text = loaded ?? (raw && isCmd ? raw : null)
  const clean = launch ? '' : desc.replace(/^`+|`+$/g, '').trim()
  const usable = Boolean(clean) && !primary && !isCmd
  const same =
    usable &&
    loaded !== null &&
    (clean === collapse(loaded) || clean === collapse(unwrapLoginShellCommand(loaded)))
  return { title: launch ?? (usable && !same ? desc : fallback), text }
}

function resolveCommandState(p: BlockProps, live: LiveState): CommandState {
  if (live.running) {
    return 'running'
  }
  if (p.block && isSettledBackgroundTaskState(p.block.state)) {
    return settledState(p.block.state) ?? 'unavailable'
  }
  if (live.v && (live.v.membership === 'settled' || isSettledBackgroundTaskState(live.v.state))) {
    return settledState(live.v.outcome) ?? settledState(live.v.state) ?? 'unavailable'
  }
  if (live.tracked || p.block) {
    return 'unavailable'
  }
  const { state, ended } = p.held
  return state === 'failed' || state === 'unexpected'
    ? 'failed'
    : state === 'idle' || ended
      ? 'done'
      : 'unavailable'
}

function deriveCommandStatus(p: BlockProps, live: LiveState, run: TaskRun | null, t: Translate) {
  const base = resolveCommandState(p, live)
  const hasExit = base !== 'running' && base !== 'unavailable' && run?.exitCode != null
  const state: CommandState = !hasExit ? base : run.exitCode === 0 ? 'done' : 'failed'
  const word = hasExit
    ? t('components.native-chat.tool.exitCode', 'exit {{value0}}', { value0: run.exitCode })
    : state === 'unavailable'
      ? t('components.native-chat.workerDock.unavailableState', 'Status unavailable')
      : workflowStateWord(t, state)
  const gen = live.v?.invocation.generation ?? 1
  const start = gen > 1 ? null : (live.v?.firstObservedAt ?? p.held.startedAt)
  const dur = run?.duration ?? null
  const hasTime = state !== 'unavailable' && (start !== null || (!live.running && Boolean(dur)))
  return { state, word, start, end: live.v?.settledAt ?? null, dur, hasTime }
}

type CommandStatus = ReturnType<typeof deriveCommandStatus>

function CommandStatusMeta(p: { status: CommandStatus; running: boolean; preview: string | null }) {
  const { state, word, hasTime, dur, start, end } = p.status
  const glyph = state === 'stopped' || state === 'unavailable' ? 'queued' : state
  const staticDur = hasTime && !p.running ? dur : null
  return (
    <>
      <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
        <WorkerDockGlyph glyph={glyph} />
        <span className={cn(state === 'failed' && 'text-foreground')}>{word}</span>
      </span>
      {staticDur && <span className="whitespace-nowrap">· {staticDur}</span>}
      {hasTime && !staticDur && start !== null && (
        <span className="whitespace-nowrap">
          · <CommandElapsed start={start} end={end} running={p.running} />
        </span>
      )}
      {p.preview && <span className="whitespace-nowrap">· {p.preview}</span>}
    </>
  )
}

/** Isolated 1 Hz clock leaf so ticks never re-render the dialog or command body. */
function CommandElapsed(p: { start: number; end: number | null; running: boolean }) {
  const t = useTranslate()
  const now = useNow(1_000, p.running)
  const [frozen, setFrozen] = useState<number | null>(() => (p.running ? null : p.end))
  useEffect(() => {
    if (!p.running && p.end === null && frozen === null) {
      setFrozen(readSharedNow(1_000))
    }
  }, [frozen, p.end, p.running])
  const end = p.running ? now : (p.end ?? frozen ?? now)
  return <>{formatNativeChatDuration(Math.max(0, (end - p.start) / 1000), t)}</>
}

function CommandOutputSection(p: { run: TaskRun | null; reason: string | null }) {
  const t = useTranslate()
  const { run } = p
  const reason = !run
    ? p.reason
    : run.commandOutput === null && run.exitCode === null
      ? run.sentence
      : null
  const out = run?.commandOutput
  if (!reason && out == null && !run?.output) {
    return null
  }
  const label = t('components.native-chat.workerDock.output', 'Output')
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {reason && <p className={REASON_CLS}>{reason}</p>}
      {out != null && (
        <div className="flex min-w-0 flex-col gap-1">
          <div className="text-xs leading-4 text-(--notice-description)">{label}</div>
          <ScrollablePre text={out} label={label} className="max-h-36" />
        </div>
      )}
      {run?.output && <p className={FILE_CLS}>{run.output}</p>}
    </div>
  )
}

function ScrollablePre(p: {
  text: string
  label: string
  preRef?: React.RefObject<HTMLPreElement | null>
  gutter?: React.ReactNode
  className?: string
}) {
  const own = useRef<HTMLPreElement>(null)
  const ref = p.preRef ?? own
  const [over, setOver] = useState(false)
  const [focus, setFocus] = useState(false)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) {
      return
    }
    const measure = () => setOver(el.scrollHeight > el.clientHeight + 1)
    measure()
    const obs = new ResizeObserver(measure)
    obs.observe(el)
    return () => obs.disconnect()
  }, [ref, p.text])
  const stop = over || focus
  return (
    <div className={PRE_BOX}>
      <pre
        ref={ref}
        tabIndex={stop ? 0 : undefined}
        role={stop ? 'region' : undefined}
        aria-label={stop ? p.label : undefined}
        onFocus={() => setFocus(true)}
        onBlur={() => setFocus(false)}
        className={cn(PRE_CLS, p.className)}
      >
        {p.text}
      </pre>
      {p.gutter}
    </div>
  )
}

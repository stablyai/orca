import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { PRIMARY_COMMAND_PREFIX } from '#shared/agent-session/view/structured-session-foreground-commands'
import type { AgentChildWorkView } from '#shared/agent-status/child-work/agent-status-child-work-view'
import {
  isSettledBackgroundTaskState,
  normalizeBackgroundTaskState
} from '#shared/native-chat/input/task-lists/native-chat-background-task-row'
import type { NativeChatBackgroundTaskBlock } from '#shared/native-chat/native-chat-types'
import { nativeChatLooksLikeCommand } from '#shared/native-chat/tools/native-chat-tidy-command'
import {
  nativeChatCommandDescription,
  nativeChatFullCommand,
  nativeChatPlainCommandInput
} from '#shared/native-chat/tools/native-chat-tool-input-text'
import { unwrapLoginShellCommand } from '#shared/native-chat/tools/native-chat-tool-preview-prefix'
import { nativeChatBackgroundTaskRun } from '#shared/native-chat/transcript/turns/native-chat-background-task-run'
import type { Translate } from '@/i18n/use-translate'
import { sayBackgroundTaskTranslated } from '@/lib/agent-status/presentation/background-task-words-text'
import type { WorkerDockRowView } from './WorkerDockRow'

export type CommandStatus =
  | 'running'
  | 'settling'
  | 'done'
  | 'failed'
  | 'stopped'
  | 'unavailable'
export type HistoryCommand = { text: string | null; copyable: boolean; description: string | null }

const EXIT_CODE_RE = /\bexit code:? ?(-?\d+)\b/i
type Settled = Exclude<CommandStatus, 'running' | 'settling'>
const SETTLED: Partial<Record<string, Settled>> = {
  done: 'done',
  blocked: 'failed',
  idle: 'stopped'
}
const OUTCOME: Partial<Record<string, Settled>> = {
  succeeded: 'done',
  failed: 'failed',
  cancelled: 'stopped'
}
const collapse = (text: string): string => text.replace(/\s+/g, ' ').trim()
const isHyphenWord = (p: string): boolean =>
  p.length > 0 && p.length <= 32 && p.includes('-') && !/^\s/.test(p)

export function findLiveCommandView(
  views: readonly AgentChildWorkView[] | undefined,
  held: Pick<WorkerDockRowView, 'commandDetail' | 'providerId'>
): AgentChildWorkView | undefined {
  if (!views?.length) {
    return undefined
  }
  const t = held.commandDetail
  if (t) {
    return views.find(
      (v) =>
        v.id === t.childWorkId &&
        v.invocation.invocationId === t.invocationId &&
        v.invocation.generation === t.generation
    )
  }
  return held.providerId
    ? views.find((v) => v.kind === 'command' && v.providerId === held.providerId)
    : undefined
}

export const isLiveCommandRunning = (view: AgentChildWorkView | undefined): boolean =>
  view !== undefined && view.membership === 'live' && !isSettledBackgroundTaskState(view.state)

/** 1) Launch tool call description, 2) non-command view description, 3) "Command". Never row.title. */
export function resolveCommandDialogTitle(
  launchDescription: string | null,
  viewDescription: string | undefined,
  loadedCommand: string | null,
  fallbackTitle: string
): string {
  if (launchDescription) {
    return launchDescription
  }
  if (viewDescription) {
    const collapsed = collapse(viewDescription)
    const words = collapsed.replace(/^`+|`+$/g, '').trim()
    const same =
      loadedCommand !== null &&
      (words === collapse(loadedCommand) ||
        words === collapse(unwrapLoginShellCommand(loadedCommand)))
    if (
      words &&
      !collapsed.startsWith(PRIMARY_COMMAND_PREFIX) &&
      !nativeChatLooksLikeCommand(collapsed) &&
      !same
    ) {
      return collapsed
    }
  }
  return fallbackTitle
}

/** Plain unshortened stored string is copyable verbatim; trimmed/unwrapped/shortened/argv is Preview only. */
export function extractHistoryCommand(item: AgentJournalRenderItem): HistoryCommand {
  if (item.body.kind !== 'tool-call') {
    return { text: null, copyable: false, description: null }
  }
  const description = nativeChatCommandDescription(item.body.input)
  const plain = nativeChatPlainCommandInput(item.body.input)
  if (!item.shortened && plain !== null && plain.trim().length > 0) {
    return { text: plain, copyable: true, description }
  }
  const preview = (plain?.trim() ? plain : null) ?? nativeChatFullCommand(item.body.input)
  return { text: preview, copyable: false, description }
}

export function resolveCommandPreviewFallback(viewDescription: string | undefined): string | null {
  const trimmed = viewDescription?.trim()
  return viewDescription &&
    trimmed &&
    !trimmed.startsWith(PRIMARY_COMMAND_PREFIX) &&
    nativeChatLooksLikeCommand(trimmed)
    ? viewDescription
    : null
}

/** Keep short hyphenated flags intact up to 4,000 chars and 200 tokens; otherwise one plain text node. */
export function splitCommandHyphenatedTokens(
  text: string
): { text: string; wrap: boolean; offset: number }[] | null {
  if (text.length > 4_000) {
    return null
  }
  let count = 0
  let offset = 0
  const tokens: { text: string; wrap: boolean; offset: number }[] = []
  for (const part of text.split(/(\s+)/)) {
    const wrap = isHyphenWord(part)
    if (wrap && ++count > 200) {
      return null
    }
    tokens.push({ text: part, wrap, offset })
    offset += part.length
  }
  return count > 0 ? tokens : null
}

export function resolveCommandStatus(
  liveRunning: boolean,
  openedRunning: boolean,
  hasChildViews: boolean,
  completionChecked: boolean,
  block: NativeChatBackgroundTaskBlock | null,
  liveView: AgentChildWorkView | undefined,
  held: Pick<WorkerDockRowView, 'state' | 'ended'>
): CommandStatus {
  if (liveRunning) {
    return 'running'
  }
  if (block) {
    const state = normalizeBackgroundTaskState(block.state)
    if (isSettledBackgroundTaskState(state)) {
      return SETTLED[state] ?? 'unavailable'
    }
  }
  const viewSettled =
    liveView && (liveView.membership === 'settled' || isSettledBackgroundTaskState(liveView.state))
  if (viewSettled) {
    return (
      (liveView.outcome ? OUTCOME[liveView.outcome] : undefined) ??
      SETTLED[normalizeBackgroundTaskState(liveView.state)] ??
      'unavailable'
    )
  }
  if (openedRunning && !completionChecked) {
    return 'settling'
  }
  if (!openedRunning && !hasChildViews && !block) {
    if (held.state === 'failed' || held.state === 'unexpected') {
      return 'failed'
    }
    if (held.state === 'idle' || held.ended) {
      return 'done'
    }
  }
  return 'unavailable'
}

export function commandStatusLabel(status: CommandStatus, t: Translate): string | null {
  switch (status) {
    case 'running':
      return t('components.native-chat.workerDock.running', 'Running')
    case 'done':
      return t('components.native-chat.workflowRun.done', 'Done')
    case 'failed':
      return t('components.native-chat.workerDock.failed', 'Failed')
    case 'stopped':
      return t('components.native-chat.workflowRun.stopped', 'Stopped')
    case 'unavailable':
      return t('components.native-chat.workerDock.unavailableState', 'Status unavailable')
    case 'settling':
      return null
  }
}

export function resolveCommandExtras(
  block: NativeChatBackgroundTaskBlock | null,
  heldReason: string | null,
  t: Translate
) {
  if (!block) {
    return { output: null, exitCode: null, reason: heldReason, outputFile: null, duration: null }
  }
  const run = nativeChatBackgroundTaskRun(block, sayBackgroundTaskTranslated, t)
  const errorExit = run.exitCode === null && block.error ? EXIT_CODE_RE.exec(block.error) : null
  const exitCode = run.exitCode ?? (errorExit ? Number(errorExit[1]) : null)
  const hideExit = run.dotState === 'done' && exitCode === 0
  return {
    output: run.commandOutput,
    exitCode,
    reason: run.commandOutput === null && run.sentence !== null && !hideExit ? run.sentence : null,
    outputFile: run.output,
    duration: run.duration
  }
}

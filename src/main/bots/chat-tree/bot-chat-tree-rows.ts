// A bots.chatTree row's own state (live, read) from the host's status rows, and the rows that are not
// native chats: terminal-only automation runs.
import {
  isWindowlessAgentCleared,
  isWindowlessAgentUnread
} from '../../../shared/agent-status/presentation/agent-turn-unread'
import type { RuntimeEvents } from '../../runtime/events/runtime-events-contract'
import type { AgentStatusIpcPayload } from '../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { agentBackgroundWait } from '#shared/agent-status/lifecycle/agent-background-wait'
import { getAutomationRunLastRunAt } from '../../../shared/automations/history/automation-run'
import { getToneForAutomationRunStatus } from '../../../shared/automation-last-run'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import { automationRunDot } from '../../../shared/bots/work/bot-activity-model'
import type { BotChatFacts } from '../../../shared/bots/chat-tree/bot-chat-tree-model'

export function chatLive(
  row: AgentStatusIpcPayload | undefined,
  fallback: 'idle' | 'replying' = 'idle'
): Pick<BotChatFacts, 'live' | 'waitsOnBackground'> {
  if (row?.state === 'blocked' || row?.state === 'waiting') {
    return { live: 'needs-you' }
  }
  if (row?.state !== 'working') {
    return { live: fallback }
  }
  return agentBackgroundWait(row)
    ? { live: 'replying', waitsOnBackground: true }
    : { live: 'replying' }
}

export type BotChatUnread = (paneKey: string, status?: AgentStatusIpcPayload) => boolean

/** Snapshot the read source once for all rows. A reloading desktop still owns its marks. */
export function botChatUnreadForTree(
  events: Pick<RuntimeEvents, 'agentList' | 'readWindowlessMarks'>
): BotChatUnread {
  const publication = events.agentList.read()
  if (publication) {
    return (paneKey) => publication.verdicts[paneKey]?.unread === true
  }
  const marks = events.readWindowlessMarks()
  return (paneKey, status) =>
    !!marks &&
    !!status &&
    !isWindowlessAgentCleared(status, marks, paneKey) &&
    isWindowlessAgentUnread(status, marks, paneKey)
}

/** Automation runs with no chat of their own, each listed as a chat row like a run that has one. */
export function terminalRunChats(
  runs: readonly AutomationRun[],
  automationById: ReadonlyMap<string, Automation>,
  rowByPaneKey: ReadonlyMap<string, AgentStatusIpcPayload>
): BotChatFacts[] {
  return runs.flatMap((run): BotChatFacts[] => {
    const automation = automationById.get(run.automationId)
    if (run.chatSessionId || skippedBeforeLaunch(run) || !automation) {
      return []
    }
    const running = automationRunDot(run.status) === 'working'
    const pane = running && run.terminalPaneKey ? rowByPaneKey.get(run.terminalPaneKey) : undefined
    return [
      {
        chatId: terminalRunChatId(run.id),
        title: automation.name,
        origin: 'automation',
        ...chatLive(pane, running ? 'replying' : 'idle'),
        lastActiveAt: getAutomationRunLastRunAt(run),
        unread: false,
        closed: false,
        tab: false,
        run: {
          automationId: automation.id,
          runId: run.id,
          ...(run.workspaceId ? { worktreeId: run.workspaceId } : {}),
          ...(run.terminalPaneKey ? { paneKey: run.terminalPaneKey } : {})
        }
      }
    ]
  })
}

/** A skip that never opened a terminal or chat (a failed precheck, say) has nothing to show as a chat. */
function skippedBeforeLaunch(run: AutomationRun): boolean {
  return (
    run.launchedAt === undefined &&
    !run.terminalPaneKey &&
    !run.terminalSessionId &&
    getToneForAutomationRunStatus(run.status) === 'skipped'
  )
}

export function terminalRunChatId(runId: string): string {
  return `run:${runId}`
}

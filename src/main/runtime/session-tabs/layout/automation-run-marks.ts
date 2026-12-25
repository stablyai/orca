import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import {
  hasUnsettledOrchestrationDispatch,
  type AgentStatusOrchestrationContext
} from '#shared/agent-status/contracts/agent-status-types'
import { chatPaneKey, chatPaneKeySessionId } from '#shared/agent-session/view/chat-pane-address'
import { structuredAgentSessionHostTabId } from '#shared/agent-session/view/structured-agent-session-host-tab-id'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import type { AutomationRunMark } from '#shared/workspace-layout/tab-groups/tab-types'
import type { LayoutTab } from '#shared/workspace-layout/workspace-layout-model'
import type { WindowLayoutCommand } from '../../terminal/layout/runtime-layout-apply'

export type AutomationRunMarksHost = {
  tabOf(workspace: string, tabId: string): LayoutTab | null | undefined
  statusesOf(paneKey: string): readonly AgentStatusIpcPayload[]
  orchestration(): Record<string, AgentStatusOrchestrationContext> | undefined
  hasUnreadMail(mailbox: string): boolean
  applyLayoutCommand(command: WindowLayoutCommand): Promise<unknown>
}

/** Keeps on a run's tab whether its own work is over, so every window and computer shows the same. */
export class AutomationRunMarks {
  /** Pane keys of finished runs whose workers are not. */
  private readonly waiting = new Set<string>()
  /** The conversation each run began in. */
  private readonly sessions = new Map<string, string>()
  private settling: Promise<unknown> = Promise.resolve()

  constructor(private readonly host: AutomationRunMarksHost) {}

  async start(run: {
    workspaceId: string
    terminalPaneKey?: string | null
    chatSessionId?: string | null
  }): Promise<void> {
    const paneKey = run.chatSessionId ? chatPaneKey(run.chatSessionId) : run.terminalPaneKey
    const target = paneKey && this.find(run.workspaceId, paneKey)
    if (target) {
      await this.write(run.workspaceId, target.tab, { pane: target.pane })
      // Its first statuses may have come before the mark.
      this.observe(paneKey)
    }
  }

  /** Resolves once every change so far is on its tab. */
  observe(paneKey: string): Promise<unknown> {
    const workspace = this.statusOf(paneKey)?.worktreeId
    if (workspace && this.find(workspace, paneKey)?.tab.automationRun) {
      // In turn: a write in flight must land before the next status is judged against it.
      this.settling = this.settling
        .then(() => this.settle(workspace, paneKey))
        .catch((error: unknown) => console.warn('[automations] could not update a run tab:', error))
    }
    return this.settling
  }

  workersChanged(): Promise<unknown> {
    this.waiting.forEach((paneKey) => this.observe(paneKey))
    return this.settling
  }

  private statusOf(paneKey: string) {
    const rows = this.host.statusesOf(paneKey).filter((row) => !row.providerSessionOnly)
    return rows.toSorted((a, b) => b.receivedAt - a.receivedAt)[0]
  }

  private find(workspace: string, paneKey: string) {
    const chat = chatPaneKeySessionId(paneKey)
    const terminal = chat ? null : parsePaneKey(paneKey)
    const pane = chat ?? terminal?.leafId
    const tabId = chat ? structuredAgentSessionHostTabId(chat) : terminal?.tabId
    const tab = tabId && this.host.tabOf(workspace, tabId)
    return tab && pane ? { tab, pane } : null
  }

  private async settle(workspace: string, paneKey: string): Promise<void> {
    this.waiting.delete(paneKey)
    const found = this.find(workspace, paneKey)
    const mark = found?.tab.automationRun
    const status = this.statusOf(paneKey)
    if (!found || mark?.pane !== found.pane || !status) {
      return
    }
    const session = status.providerSession?.id
    const began = this.sessions.get(paneKey)
    if (session) {
      this.sessions.set(paneKey, session)
    }
    // A new turn after the end, or a new conversation in the pane, is the person's own.
    const isPersons = mark.over
      ? status.state === 'working'
      : began && session && session !== began && !status.hasEarlierTurns
    if (isPersons) {
      this.sessions.delete(paneKey)
      await this.write(workspace, found.tab, null)
    } else if (
      !mark.over &&
      status.state === 'done' &&
      !status.sessionBoundary &&
      !status.restoredUnconfirmed
    ) {
      if (this.hasOpenWorkers(paneKey)) {
        this.waiting.add(paneKey)
      } else {
        this.sessions.delete(paneKey)
        await this.write(workspace, found.tab, { ...mark, over: true })
      }
    }
  }

  /** A settled worker's unread report still wakes the run. */
  private hasOpenWorkers(paneKey: string): boolean {
    return Object.values(this.host.orchestration() ?? {}).some(
      (worker) =>
        worker.parentPaneKey === paneKey &&
        (hasUnsettledOrchestrationDispatch(worker) ||
          (!!worker.orchestrationRunId &&
            this.host.hasUnreadMail(`run:${worker.orchestrationRunId}`)))
    )
  }

  private write(workspace: string, tab: LayoutTab, automationRun: AutomationRunMark | null) {
    return this.host.applyLayoutCommand({
      type: 'setTabProps',
      workspace,
      tabId: tab.id,
      automationRun
    })
  }
}

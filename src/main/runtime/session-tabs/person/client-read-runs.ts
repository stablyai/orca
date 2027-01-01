import { defaultAgentChatLabel } from '#shared/agent-session/conversation-naming/agent-session-chat-label'
import { structuredAgentSessionHostTabId } from '#shared/agent-session/view/structured-agent-session-host-tab-id'
import type { PersistedMobileClientTabSelections } from '#shared/orca-profiles/persisted-state-types'
import type { RuntimeMobileSessionAgentTab } from '#shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { RuntimeMobileSessionTabsResult } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { worktreeIdsEqual } from '#shared/worktree/id'
import {
  isBotBackgroundRun,
  type BotBackgroundRuns
} from '../../../bots/automations/bot-background-run-records'
import { readAgentSessionRecordStore } from '../../orchestration/addressing/session-lineage/structured-session-lineage'
import { withStructuredChatStatus } from '../../session-lifecycle/projection/runtime-mobile-structured-tab-status'
import { sessionTabPlaceCheck } from '../../orchestration/mailbox/routing/structured-session-mail-address'

/** The bots' background runs each phone opened only to read: a row in that phone's list, no tab. */
export class ClientReadRuns {
  /** Row ids by client. */
  private readonly rowsByClient = new Map<string, Set<string>>()

  constructor(
    private readonly getRuns: () => BotBackgroundRuns,
    private readonly getStatusRows: Parameters<typeof withStructuredChatStatus>[2]
  ) {}

  /** A phone's saved pick is all that names the run it was reading before a restart. */
  restore(picks: PersistedMobileClientTabSelections): void {
    for (const [client, byWorktree] of Object.entries(picks)) {
      for (const { activeTabId } of Object.values(byWorktree)) {
        if (activeTabId?.startsWith(structuredAgentSessionHostTabId(''))) {
          this.add(client, activeTabId)
        }
      }
    }
  }

  /** False when the session is no background run, or ever had a tab: it opens as any chat does. */
  open(client: string, sessionId: string): boolean {
    const rowId = structuredAgentSessionHostTabId(sessionId)
    const run = this.runOf(rowId)
    const opens = run !== null && !run.reopenedAt && placeOf(sessionId) === 'background'
    if (opens) {
      this.add(client, rowId)
    }
    return opens
  }

  has(client: string | undefined, rowId: string): boolean {
    return Boolean(client && this.rowsByClient.get(client)?.has(rowId))
  }

  /** The run behind a row only this client reads. */
  read(client: string | undefined, rowId: string) {
    return this.has(client, rowId) ? this.runWithoutTab(rowId) : null
  }

  /** The background run behind a row, whoever reads it, until it gets its tab. */
  runWithoutTab(rowId: string) {
    const run = this.runOf(rowId)
    // A run shown as a tab by an older Orca has no `reopenedAt`.
    return run && !run.reopenedAt && placeOf(run.sessionId) !== 'tab' ? run : null
  }

  close(client: string | undefined, rowId: string): boolean {
    return Boolean(client && this.rowsByClient.get(client)?.delete(rowId))
  }

  forgetClient(client: string): void {
    this.rowsByClient.delete(client)
  }

  withRows(frame: RuntimeMobileSessionTabsResult, client?: string): RuntimeMobileSessionTabsResult {
    const rowIds = client ? this.rowsByClient.get(client) : undefined
    const rows = [...(rowIds ?? [])].flatMap((id): RuntimeMobileSessionAgentTab[] => {
      const run = this.runOf(id)
      // A run just given its tab keeps its row until the list holds that tab.
      return run &&
        (!run.reopenedAt || placeOf(run.sessionId) === 'tab') &&
        worktreeIdsEqual(run.location.workspaceId, frame.worktree) &&
        !frame.tabs.some((tab) => tab.type === 'agent-session' && tab.sessionId === run.sessionId)
        ? [
            withStructuredChatStatus(
              {
                type: 'agent-session',
                id,
                title: run.conversationName ?? defaultAgentChatLabel(run.provider),
                sessionId: run.sessionId,
                agent: run.provider,
                isActive: false
              },
              frame.worktree,
              this.getStatusRows
            )
          ]
        : []
    })
    return rows.length > 0 ? { ...frame, tabs: [...frame.tabs, ...rows] } : frame
  }

  private add(client: string, rowId: string): void {
    this.rowsByClient.set(client, (this.rowsByClient.get(client) ?? new Set()).add(rowId))
  }

  private runOf(rowId: string) {
    const sessionId = rowId.slice(structuredAgentSessionHostTabId('').length)
    const record = readAgentSessionRecordStore()?.getRecord(sessionId)
    return record && isBotBackgroundRun(this.getRuns(), record) ? record : null
  }
}

function placeOf(sessionId: string) {
  const store = readAgentSessionRecordStore()
  return store && sessionTabPlaceCheck(store)(sessionId)
}

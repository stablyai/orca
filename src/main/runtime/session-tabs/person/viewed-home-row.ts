// The Home Chat of the person whose workspace someone else views, while none of that person's tabs
// holds it: a row in the viewer's list alone. Their own list and its saved tabs never take it.
import type { Bot } from '#shared/bot-types'
import { botHome } from '#shared/bots/chats/bot-home-of'
import { structuredAgentSessionHostTabId } from '#shared/agent-session/view/structured-agent-session-host-tab-id'
import { defaultAgentChatLabel } from '#shared/agent-session/conversation-naming/agent-session-chat-label'
import type { RuntimeMobileSessionTabsResult } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { personWorkspaceKey } from '#shared/workspace/identity/person-workspace-key'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { teammateOfViewDevice } from '../../../bots/team-share/teammate-view-caller'
import { readAgentSessionRecordStore } from '../../orchestration/addressing/session-lineage/structured-session-lineage'
import { withStructuredChatStatus } from '../../session-lifecycle/projection/runtime-mobile-structured-tab-status'
import { structuredConversationTabNamer } from '../chat/structured-conversation-tab-namer'

export class ViewedHomeRow {
  constructor(
    private readonly getBots: () => readonly Bot[],
    private readonly getStatusRows: Parameters<typeof withStructuredChatStatus>[2]
  ) {}

  /** The viewed person's Home, when `client` is a view of `list` and the chat still exists. */
  private homeOf(client: string | undefined, list: string) {
    const person = client ? teammateOfViewDevice(client) : null
    const bot = person && this.getBots().find((entry) => entry.id === person.botId)
    if (
      !bot ||
      personWorkspaceKey({ folderWorkspaceId: bot.folderWorkspaceId, ...person }) !== list
    ) {
      return null
    }
    const sessionId = botHome(bot, person)
    const record = sessionId ? readAgentSessionRecordStore()?.getRecord(sessionId) : null
    return record ? { record, home: folderWorkspaceKey(bot.folderWorkspaceId) } : null
  }

  /** The chat behind `rowId`, if it is that Home's row. */
  read(client: string | undefined, list: string, rowId: string): { sessionId: string } | null {
    const record = this.homeOf(client, list)?.record
    return record && structuredAgentSessionHostTabId(record.sessionId) === rowId
      ? { sessionId: record.sessionId }
      : null
  }

  withRow(frame: RuntimeMobileSessionTabsResult, client?: string): RuntimeMobileSessionTabsResult {
    const viewed = this.homeOf(client, frame.worktree)
    if (!viewed) {
      return frame
    }
    const { sessionId, provider } = viewed.record
    if (frame.tabs.some((tab) => tab.type === 'agent-session' && tab.sessionId === sessionId)) {
      return frame
    }
    const id = structuredAgentSessionHostTabId(sessionId)
    const row = withStructuredChatStatus(
      {
        type: 'agent-session',
        id,
        title:
          structuredConversationTabNamer(viewed.home, () => undefined)(sessionId) ??
          defaultAgentChatLabel(provider),
        sessionId,
        agent: provider,
        isActive: false,
        isPinned: true,
        viewerOnly: true
      },
      viewed.home,
      this.getStatusRows
    )
    const [first, ...others] = frame.tabGroups ?? []
    return {
      ...frame,
      tabs: [row, ...frame.tabs],
      ...(first ? { tabGroups: [{ ...first, tabOrder: [id, ...first.tabOrder] }, ...others] } : {})
    }
  }
}

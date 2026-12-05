// Pure stand-in rule for a bot's tabless sessions: built only in the window that owns the target
// home, and never for a side chat popped out into a tab window.
import { ownBotHost } from '@/lib/bot-hosts'
import {
  currentWindowKey,
  getWindowOwnershipSnapshot,
  ownerWindowKeyOfAgentSession,
  ownerWindowKeyOfWorkspace
} from '@/lib/workspace/ownership/window-ownership-client'
import type { AgentSessionStatusSummary } from '../../../../shared/agent-session/agent-session-wire'
import { isStructuredAgentId } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import type { AgentSessionStatusSnapshot } from '../../../../shared/agent-session/view/agent-session-status-snapshot-fold'
import {
  chatPaneKey,
  structuredAgentSessionTabId
} from '../../../../shared/agent-session/view/structured-agent-session-projection'
import type { Bot } from '../../../../shared/bot-types'
import { isBotGroupMemberSession, type BotGroup } from '../../../../shared/bots/bot-group'
import {
  MAIN_WINDOW_KEY,
  type WindowOwnershipSnapshot
} from '../../../../shared/window-ownership/window-claims'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import {
  structuredTabsShowingConversation,
  type StructuredTab
} from '../native-chat/session/status/structured-agent-session-tabs'

export const NO_BOT_BACKGROUND_SESSIONS: readonly StructuredTab[] = []

export type BotStandInOwnership = {
  readonly snapshot: WindowOwnershipSnapshot
  readonly windowKey: string
}

export function currentBotStandInOwnership(): BotStandInOwnership {
  return {
    snapshot: getWindowOwnershipSnapshot(),
    windowKey: currentWindowKey()
  }
}

const groupHomesByGroups = new WeakMap<readonly BotGroup[], Map<string, string>>()

/** Each current or former member session's group home; the first group holding it wins, as in findBotGroupRoomOfSession. */
function groupHomesBySession(groups: readonly BotGroup[]): Map<string, string> {
  let homes = groupHomesByGroups.get(groups)
  if (!homes) {
    homes = new Map()
    for (const group of groups) {
      const home = folderWorkspaceKey(group.folderWorkspaceId)
      for (const room of [group, ...(group.threads ?? [])]) {
        for (const sessionId of [
          ...room.members.map((member) => member.sessionId),
          ...(room.formerSessionIds ?? [])
        ]) {
          if (!homes.has(sessionId)) {
            homes.set(sessionId, home)
          }
        }
      }
    }
    groupHomesByGroups.set(groups, homes)
  }
  return homes
}

/** Where a bot session with no tab stands in; null when it has a tab, its target home is owned
 *  by another window, its tab is popped out to a tab window, or it is no bot's. */
export function botSessionStandIn(
  bots: readonly Bot[],
  groups: readonly BotGroup[],
  unifiedTabsByWorktree: Record<string, Tab[]>,
  ownership: BotStandInOwnership = currentBotStandInOwnership()
): (summary: AgentSessionStatusSummary) => string | null {
  const executionHostId = ownBotHost().hostId
  const homes = new Set<string>(bots.map((bot) => folderWorkspaceKey(bot.folderWorkspaceId)))
  const groupHomes = groupHomesBySession(groups)
  const opened = new Map<string, Set<string>>()
  const singleMainWindow =
    ownership.windowKey === MAIN_WINDOW_KEY &&
    Object.keys(ownership.snapshot.ownerByWorkspace).length === 0
  const ownsTarget = (targetWorkspaceId: string): boolean =>
    singleMainWindow ||
    ownerWindowKeyOfWorkspace(targetWorkspaceId, executionHostId, ownership.snapshot) ===
      ownership.windowKey
  let splitSessionsElsewhere: ReadonlySet<string> | null = null
  const isDrawnInSplitWindowElsewhere = (sessionId: string): boolean => {
    const splitByWorkspace = ownership.snapshot.splitByWorkspace
    if (!splitByWorkspace) {
      return false
    }
    if (splitSessionsElsewhere === null) {
      const sessions = new Set<string>()
      for (const entries of Object.values(splitByWorkspace)) {
        for (const entry of entries) {
          if (entry.windowKey === ownership.windowKey || !entry.agentSessionIds) {
            continue
          }
          for (const id of entry.agentSessionIds) {
            sessions.add(id)
          }
        }
      }
      splitSessionsElsewhere = sessions
    }
    return splitSessionsElsewhere.has(sessionId)
  }
  return ({ sessionId, workspaceId, agent }) => {
    if (!homes.has(workspaceId) || !isStructuredAgentId(agent)) {
      return null
    }
    const isGroupMember = isBotGroupMemberSession(sessionId)
    const targetWorkspaceId = isGroupMember
      ? (groupHomes.get(sessionId) ?? workspaceId)
      : workspaceId
    if (!ownsTarget(targetWorkspaceId)) {
      return null
    }
    // A chat popped out into a tab window is owned and drawn there (resolved from main's claim model,
    // regardless of tab-id shape such as reopened `agent-chat-tab-v1-<uuid>` tabs).
    if (
      ownership.snapshot.splitByWorkspace &&
      (isDrawnInSplitWindowElsewhere(sessionId) ||
        (!isGroupMember &&
          ownerWindowKeyOfAgentSession(
            workspaceId,
            sessionId,
            executionHostId,
            ownership.snapshot
          ) !== ownership.windowKey))
    ) {
      return null
    }
    let tabbed = opened.get(workspaceId)
    if (!tabbed) {
      tabbed = new Set((unifiedTabsByWorktree[workspaceId] ?? []).map((tab) => tab.entityId))
      opened.set(workspaceId, tabbed)
    }
    // A tab in any workspace shows it, so that tab, not a stand-in, carries its status.
    if (
      tabbed.has(sessionId) ||
      !structuredTabsShowingConversation(unifiedTabsByWorktree, chatPaneKey(sessionId)).next().done
    ) {
      return null
    }
    return targetWorkspaceId
  }
}

export function projectBotSessions(
  sessions: AgentSessionStatusSnapshot,
  standIn: (summary: AgentSessionStatusSummary) => string | null
): readonly StructuredTab[] {
  const tabs: StructuredTab[] = []
  const executionHostId = ownBotHost().hostId
  for (const summary of sessions.values()) {
    const worktreeId = standIn(summary)
    if (worktreeId === null) {
      continue
    }
    const { sessionId, agent } = summary
    const id = structuredAgentSessionTabId(sessionId)
    tabs.push({
      id,
      entityId: sessionId,
      groupId: id,
      worktreeId,
      executionHostId,
      contentType: 'agent-session',
      agentSessionAgent: agent,
      label: '',
      customLabel: null,
      color: null,
      sortOrder: 0,
      createdAt: 0
    })
  }
  return tabs.length > 0 ? tabs : NO_BOT_BACKGROUND_SESSIONS
}

/** The bot sessions this host lists that have no tab, each as the tab it would open as. */
export function botBackgroundSessionTabs(
  bots: readonly Bot[],
  groups: readonly BotGroup[],
  sessions: AgentSessionStatusSnapshot,
  unifiedTabsByWorktree: Record<string, Tab[]>,
  ownership: BotStandInOwnership = currentBotStandInOwnership()
): readonly StructuredTab[] {
  if (bots.length === 0) {
    return NO_BOT_BACKGROUND_SESSIONS
  }
  return projectBotSessions(
    sessions,
    botSessionStandIn(bots, groups, unifiedTabsByWorktree, ownership)
  )
}

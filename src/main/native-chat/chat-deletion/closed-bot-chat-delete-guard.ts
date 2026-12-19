import { isOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { botHomes } from '../../../shared/bots/bot-home-of'
import { botOfHomeWorkspace } from '../../../shared/bots/bot-homes'
import { botOfSession } from '../../bots/bot-session-tabs'
import { findLinksForSession } from '../../external-conversations/external-conversation-links'
import { keptProviderRelay } from '../../provider-relay/app-provider-relays'
import { keptProviderRelayOutstanding } from '../../provider-relay/provider-relay-agent-capabilities'
import { providerRelayPlacedRun } from '../../provider-relay/provider-relay-placed-records'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { conversationRecordReader } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { sessionTabClosedCheck } from '../../runtime/orchestration/mailbox/routing/structured-session-mail-address'
import type { StructuredAgentSessionHost } from '../agent-session-wire/host/structured-agent-session-host'

export type ClosedBotChatSelection = { botId: string; sessionIds: readonly string[] }

/** Revalidate the owner's exact closed-chat selection while its session lanes are held. */
export function closedBotChatCanBeDeleted(
  runtime: OrcaRuntimeService,
  host: StructuredAgentSessionHost,
  selection: ClosedBotChatSelection,
  root: string,
  latest: { root: string; records: readonly AgentSessionRecord[] } | null
): boolean {
  const currentBot = botOfSession(runtime.bots, root, host)
  if (!currentBot || currentBot.id !== selection.botId || currentBot.shareViewer) {
    return false
  }
  const { sessionIds } = selection
  const confirmed = new Set(sessionIds)
  if (
    !confirmed.has(root) ||
    confirmed.size !== sessionIds.length ||
    latest?.root !== root ||
    latest.records.length !== confirmed.size ||
    latest.records.some(({ sessionId }) => !confirmed.has(sessionId))
  ) {
    return false
  }
  // The answering host's unscoped automation list includes all of its authorities.
  // Never orphan a chat-bound automation, a Run's coordinator, or unread mail.
  try {
    const store = runtime.requireStore()
    const db = runtime.getOrchestrationDb()
    for (const id of confirmed) {
      if (
        !isOrcaSessionId(id) ||
        findLinksForSession(store, id).length > 0 ||
        db.runsBoundToCoordinator({
          orcaSessionId: id,
          paneKey: null,
          terminalHandle: null
        }).length > 0
      ) {
        return false
      }
    }
    const unread = db.listUnreadBotRequests(currentBot.id)
    // Match dropUnreadBotRequests so the guard never overlooks mail that deletion would drop.
    if (unread.some(({ message }) => sessionIds.some((id) => message.to_handle.endsWith(id)))) {
      return false
    }
    if (
      runtime
        .listAutomationsForScope()
        .automations.some(
          (automation) =>
            automation.bot?.chat?.sessionId && confirmed.has(automation.bot.chat.sessionId)
        )
    ) {
      return false
    }
  } catch {
    return false
  }
  const isClosed = sessionTabClosedCheck(conversationRecordReader(host.deps.store))
  const homes = new Set(botHomes(currentBot).map((home) => home.sessionId))
  return latest.records.every((record) => {
    const id = record.sessionId
    const relay = keptProviderRelay(id)
    return (
      !!botOfHomeWorkspace([currentBot], record.location.workspaceId) &&
      !homes.has(id) &&
      isClosed(id) &&
      !providerRelayPlacedRun(record) &&
      (!relay || !keptProviderRelayOutstanding(relay.info)) &&
      !host.isSessionTabVisible(id) &&
      // The tab API always names the owner, even when the owner's tab isn't open.
      runtime.chatTabPeople(id).length <= 1
    )
  })
}

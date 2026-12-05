import { isOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { botHomes } from '../../../shared/bots/bot-home-of'
import { botOfSession } from '../../bots/bot-session-tabs'
import { keptProviderRelay } from '../../provider-relay/app-provider-relays'
import { keptProviderRelayOutstanding } from '../../provider-relay/provider-relay-agent-capabilities'
import { providerRelayPlacedRun } from '../../provider-relay/provider-relay-placed-records'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { sessionTabClosedCheck } from '../../runtime/orchestration/mailbox/routing/structured-session-mail-address'
import type { StructuredAgentSessionHost } from '../agent-session-wire/host/structured-agent-session-host'

/** Revalidate a previously selected closed chat while all of its original session lanes are held. */
export function closedBotChatCanBeDeleted(
  runtime: OrcaRuntimeService,
  host: StructuredAgentSessionHost,
  closedBotId: string,
  root: string,
  previous: readonly AgentSessionRecord[],
  latest: { root: string; records: readonly AgentSessionRecord[] } | null
): boolean {
  const currentBot = botOfSession(runtime.bots, root, host)
  if (!currentBot || currentBot.id !== closedBotId || currentBot.shareViewer) {
    return false
  }
  const confirmed = new Set(previous.map((record) => record.sessionId))
  if (latest?.root !== root || latest.records.length !== confirmed.size) {
    return false
  }
  // The answering host's unscoped automation list includes all of its authorities.
  // Never orphan a chat-bound automation, a Run's coordinator, or unread mail.
  try {
    const db = runtime.getOrchestrationDb()
    for (const id of confirmed) {
      if (
        !isOrcaSessionId(id) ||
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
    if (unread.some(({ message }) => [...confirmed].some((id) => message.to_handle.endsWith(id)))) {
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
  const isClosed = sessionTabClosedCheck(host.deps.store)
  const homes = new Set(botHomes(currentBot).map((home) => home.sessionId))
  return latest.records.every((record) => {
    const id = record.sessionId
    const relay = keptProviderRelay(id)
    return (
      confirmed.has(id) &&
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

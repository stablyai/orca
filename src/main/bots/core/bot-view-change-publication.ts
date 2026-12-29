// What the runtime's bot views show, kept current: the Bots list's order and filter, teammates' Home
// titles, which the chat records work out from the bots' share rows, and teammates' usage on this
// computer, which the Resource Manager names from them.
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { watchLinkedBotWorkspaces } from '../bot-chat-workspace-changes'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { RuntimeBotsPart } from '../../runtime/agent-session/runtime-bots-part'
import type { TerminalRecordsPart } from '../../runtime/terminal/records/terminal-records-part'
import type { RuntimeHostPart } from '../../runtime/construction/runtime-host-part'
import type { RuntimeOrchestrationPart } from '../../runtime/orchestration/runtime-orchestration-part'
import type { ChatTabsPart } from '../../runtime/session-tabs/chat/chat-tabs-part'
import { publishBotSidebarViewChanges } from '../../runtime/client/settings/runtime-workspace-view-change-events'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  conversationRecordReader,
  lineageLiveSession
} from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { ShareNamesChange } from '../sharing/bot-share-name-changes'
import { installTeammateResourceReader } from '../team-share/teammate-resource-reader'

type BotViewRuntime = Pick<OrcaRuntimeService, 'listAutomationRuns' | 'showAutomation'> & {
  parts: {
    bots: Pick<RuntimeBotsPart, 'records' | 'notifyBotsChanged' | 'watchBotWorkspaceLinks'>
    records: Pick<TerminalRecordsPart, 'ptyRecordOf'>
    host: Pick<RuntimeHostPart, 'botShareDevices'>
    orchestration: Pick<
      RuntimeOrchestrationPart,
      'getOrchestrationDb' | 'getExistingOrchestrationDb'
    >
    chats: Pick<ChatTabsPart, 'refreshStructuredConversationTabTitle'>
  }
}

export function publishBotViewChanges(store: RuntimeStore | null, runtime: BotViewRuntime): void {
  publishBotSidebarViewChanges(store, () =>
    runtime.parts.bots.notifyBotsChanged({ kinds: ['bot'] })
  )
  runtime.parts.bots.records.shareNames.listen((change) =>
    retitleTeammateHomes(runtime.parts.chats, change)
  )
  installTeammateResourceReader(runtime, () => store?.getBots() ?? [])
  runtime.parts.bots.watchBotWorkspaceLinks = watchLinkedBotWorkspaces(store, (botIds) =>
    runtime.parts.bots.notifyBotsChanged({ kinds: ['workspaceLinks'], botIds })
  )
}

/** A changed title reaches what holds it in memory: an open chat host's naming feed and open tabs
 *  (the chats-tree index keys on the titles itself). Nothing is written for the title itself, and
 *  a closed chat host is never opened for it. */
export function retitleTeammateHomes(
  chats: Pick<ChatTabsPart, 'refreshStructuredConversationTabTitle'>,
  { bot, sessionIds }: ShareNamesChange
): void {
  const host = getStructuredAgentSessionHost()
  if (host) {
    const records = conversationRecordReader(host.deps.store)
    for (const sessionId of sessionIds) {
      const live = lineageLiveSession(records, sessionId)?.sessionId ?? sessionId
      host.publishConversationName(live)
      chats.refreshStructuredConversationTabTitle(folderWorkspaceKey(bot.folderWorkspaceId), live)
    }
  }
}

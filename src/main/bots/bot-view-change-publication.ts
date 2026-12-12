// What the runtime's bot views show, kept current: the Bots list's order and filter, teammates' Home
// titles, which the chat records work out from the bots' share rows, and teammates' usage on this
// computer, which the Resource Manager names from them.
import type { Bot } from '../../shared/bot-types'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import { publishBotSidebarViewChanges } from '../runtime/client/settings/runtime-workspace-view-change-events'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  conversationRecordReader,
  lineageLiveSession
} from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import type { ShareNamesChange } from './bot-share-name-changes'
import { installTeammateResourceReader } from './team-share/teammate-resource-reader'

type BotViewRuntime = Pick<
  OrcaRuntimeService,
  | 'bots'
  | 'botShareDevices'
  | 'notifyBotsChanged'
  | 'refreshStructuredConversationTabTitle'
  | 'getOrchestrationDb'
  | 'listAutomationRuns'
  | 'showAutomation'
  | 'ptyRecordOf'
>

export function publishBotViewChanges(
  store:
    | (NonNullable<Parameters<typeof publishBotSidebarViewChanges>[0]> &
        Pick<RuntimeStore, 'onStateWritten'> & {
          getBots?: () => Bot[]
        })
    | null,
  runtime: BotViewRuntime
): void {
  publishBotSidebarViewChanges(store, () => runtime.notifyBotsChanged({ kinds: ['bot'] }))
  // A Project ID succession saves bot bindings with the catalog, outside the bot controller.
  store?.onStateWritten?.((domains) => {
    if (
      domains?.includes('projects') &&
      (domains.includes('bots') ||
        domains.includes('botsNewerAgents') ||
        domains.includes('botOfferDrafts'))
    ) {
      runtime.notifyBotsChanged({ kinds: ['bot'] })
    }
  })
  runtime.bots.shareNames.listen((change) => retitleTeammateHomes(runtime, change))
  installTeammateResourceReader(runtime, () => store?.getBots?.() ?? [])
}

/** A changed title reaches what holds it in memory: an open chat host's naming feed and open tabs
 *  (the chats-tree index keys on the titles itself). Nothing is written for the title itself, and
 *  a closed chat host is never opened for it. */
export function retitleTeammateHomes(
  runtime: Pick<BotViewRuntime, 'refreshStructuredConversationTabTitle'>,
  { bot, sessionIds }: ShareNamesChange
): void {
  const host = getStructuredAgentSessionHost()
  if (host) {
    const records = conversationRecordReader(host.deps.store)
    for (const sessionId of sessionIds) {
      const live = lineageLiveSession(records, sessionId)?.sessionId ?? sessionId
      host.publishConversationName(live)
      runtime.refreshStructuredConversationTabTitle(folderWorkspaceKey(bot.folderWorkspaceId), live)
    }
  }
}

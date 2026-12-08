import { botHomeFolder } from '../../../bots/bot-home'
import { withStableBotOwnerHome } from '../../../bots/bot-chat-session'
import { prepareBotChatDocuments } from '../../../bots/bot-chat-documents'
import { isBotBackgroundRun } from '../../../bots/bot-background-run-records'
import { isOrcaSessionId } from '../../../../shared/agent-session/identity/orca-session-address'
import { botHomeRoots } from '../../../../shared/bots/bot-home-of'
import { botOfHomeWorkspace } from '../../../../shared/bots/bot-homes'
import { BotChatDocumentsRead } from '../../../../shared/rpc-contract/bots-params'
import { createCanonicalOrcaSessionResolver } from '../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import { readAgentSessionRecordStore } from '../../orchestration/addressing/session-lineage/structured-session-lineage'
import { defineMethod, InvalidArgumentError, notShared } from '../core'

export const BOT_CHAT_DOCUMENTS_METHOD = defineMethod({
  name: 'bots.chatDocuments',
  ...notShared('workspace'),
  params: BotChatDocumentsRead,
  handler: async (params, { runtime, caller, plugin }) => {
    if (caller?.kind !== 'desktop' || plugin) {
      throw new InvalidArgumentError('Conversation documents are local desktop views')
    }
    runtime.bots.assertEnabled()
    return withStableBotOwnerHome(params.botId, async () => {
      const bot = runtime.bots.list().find((entry) => entry.id === params.botId)
      if (!bot) {
        throw new InvalidArgumentError('Bot home was removed')
      }
      if (!params.sessionId) {
        return { documents: await prepareBotChatDocuments(botHomeFolder(bot)) }
      }
      await runtime.ensureStructuredAgentSessionHost()
      const store = readAgentSessionRecordStore()
      const record = store?.getRecord(params.sessionId)
      if (
        !store ||
        !record ||
        !isOrcaSessionId(params.sessionId) ||
        !botOfHomeWorkspace([bot], record.location.workspaceId) ||
        runtime.chatTabPersonOf(params.sessionId) !== 'owner' ||
        isBotBackgroundRun(runtime.lookAround, record)
      ) {
        throw new InvalidArgumentError('Conversation does not belong to this bot home')
      }
      const root = createCanonicalOrcaSessionResolver(store)
      const sessionId = root(params.sessionId)
      const homeOf = botHomeRoots(bot, (id) => (isOrcaSessionId(id) ? root(id) : id)).get(sessionId)
      if (homeOf && homeOf !== 'owner') {
        return { documents: null }
      }
      const isHome = homeOf === 'owner'
      return { documents: await prepareBotChatDocuments(botHomeFolder(bot), sessionId, isHome) }
    })
  }
})

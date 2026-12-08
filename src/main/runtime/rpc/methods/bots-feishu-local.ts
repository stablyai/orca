import { sessionCallerOf } from '../../orchestration/addressing/orchestration-caller-identity'
import { chatPaneKey } from '../../../external-conversations/external-conversation-chat'
import { botTurnFor } from '../../../bots/bot-turn-for'
import {
  FeishuLocalBot,
  FeishuGeneratedFile,
  FeishuLocalConnect,
  FeishuLocalQrBegin,
  FeishuLocalQrSession,
  FeishuLocalRules
} from '../../../../shared/rpc-contract/bots-feishu-local-params'
import { defineMethod, type RpcContext } from '../core'

import { ownerOnly } from './bots-caller-gates'

function ownerHost(context: RpcContext) {
  ownerOnly(context, 'Only the owner can set up a Feishu connection')
  return host(context)
}
function host(context: RpcContext) {
  const host = context.runtime.feishuLocal
  if (!host) {
    throw new Error('Local Feishu setup is unavailable on this host')
  }
  return host
}
export const BOT_FEISHU_LOCAL_METHODS = [
  defineMethod({
    name: 'bots.feishuLocal.stageFile',
    permission: 'workspace',
    share: 'not-shared',
    params: FeishuGeneratedFile,
    handler: async ({ sessionId, name, base64 }, context) => {
      const caller = sessionCallerOf(context.orchestrationCaller)?.sessionId
      if (
        caller !== sessionId ||
        (await botTurnFor(context.runtime, sessionId, { verifiedSessionId: caller })) !== 'owner'
      ) {
        throw new Error('Only the owner’s active Feishu DM turn can stage a file')
      }
      const target = context.runtime
        .getExternalConversationSeam()
        ?.replyTarget(chatPaneKey(sessionId))
      if (target?.key.source !== 'feishu-local' || target.bot?.kind !== 'bot') {
        throw new Error('This session is not a linked Feishu bot conversation')
      }
      if (target.turnId === null) {
        throw new Error('The Feishu DM turn is no longer active')
      }
      if (!target.answerDeliveryId) {
        throw new Error('The active turn has no original Feishu delivery stamp')
      }
      await host(context).stageFile(
        target.bot.botId,
        target.key.externalId,
        target.answerDeliveryId,
        name,
        Buffer.from(base64, 'base64')
      )
      return { staged: true }
    }
  }),
  defineMethod({
    name: 'bots.feishuLocal.state',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: FeishuLocalBot,
    handler: ({ botId }, context) => ownerHost(context).state(botId)
  }),
  defineMethod({
    name: 'bots.feishuLocal.profiles',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: null,
    handler: (_, context) => ownerHost(context).profiles()
  }),
  defineMethod({
    name: 'bots.feishuLocal.connect',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: FeishuLocalConnect,
    handler: async ({ botId, ...setup }, context) => {
      await ownerHost(context).connect(botId, setup)
      return host(context).state(botId)
    }
  }),
  defineMethod({
    name: 'bots.feishuLocal.qrBegin',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: FeishuLocalQrBegin,
    handler: ({ botId, dmAllowlist, group }, context) =>
      ownerHost(context).qrBegin(botId, { dmAllowlist, group })
  }),
  defineMethod({
    name: 'bots.feishuLocal.qrStatus',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: FeishuLocalQrSession,
    handler: ({ botId, sessionId }, context) => ownerHost(context).qrStatus(botId, sessionId)
  }),
  defineMethod({
    name: 'bots.feishuLocal.qrCancel',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: FeishuLocalQrSession,
    handler: ({ botId, sessionId }, context) => ownerHost(context).qrCancel(botId, sessionId)
  }),
  defineMethod({
    name: 'bots.feishuLocal.startPairing',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: FeishuLocalBot,
    handler: ({ botId }, context) => ownerHost(context).startPairing(botId)
  }),
  defineMethod({
    name: 'bots.feishuLocal.updateRules',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: FeishuLocalRules,
    handler: async ({ botId, dmAllowlist, group }, context) => {
      await ownerHost(context).updateRules(botId, { dmAllowlist, group })
      return host(context).state(botId)
    }
  }),
  defineMethod({
    name: 'bots.feishuLocal.remove',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: FeishuLocalBot,
    handler: async ({ botId }, context) => {
      await ownerHost(context).remove(botId)
      return host(context).state(botId)
    }
  })
]

// The owner's Slack thread switch and post actions for a bot's chat, from Orca or a phone; an agent's
// CLI never changes who sees the owner's words.
import {
  ConnectorSlackMirrorPost,
  ConnectorSlackMirrorSet,
  ConnectorSlackMirrorStatus
} from '#shared/rpc-contract/connectors/connector-params'
import { defineMethod } from '../../core'
import { ownerOnly } from '../bots/access/caller-gates'
import type { RuntimeBotsPart } from '../../../agent-session/runtime-bots-part'
import type { SlackMirror } from '../../../../external-conversations/slack-mirror'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

const REFUSAL = 'Only the owner can change what posts to Slack'

function requireMirror(runtime: {
  parts: { bots: Pick<RuntimeBotsPart, 'getSlackMirror'> }
}): SlackMirror {
  const mirror = runtime.parts.bots.getSlackMirror()
  if (!mirror) {
    throw new Error('connectors_disabled')
  }
  return mirror
}

export const CONNECTOR_SLACK_MIRROR_METHODS = [
  defineMethod({
    name: 'connector.slackMirror.set',
    permission: 'workspace',
    share: 'not-shared',
    // A bot chat's Slack thread switch and posts live on the bot's host.
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: ConnectorSlackMirrorSet,
    handler: (params, context): RpcResultByMethod['connector.slackMirror.set'] => {
      ownerOnly(context, REFUSAL)
      return { ok: requireMirror(context.runtime).setMirror(params.sessionId, params.on) }
    }
  }),
  defineMethod({
    name: 'connector.slackMirror.post',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: ConnectorSlackMirrorPost,
    handler: async (params, context): Promise<RpcResultByMethod['connector.slackMirror.post']> => {
      ownerOnly(context, REFUSAL)
      const mirror = requireMirror(context.runtime)
      const { sessionId, itemId } = params
      const ok =
        params.action === 'retry'
          ? await mirror.retry(sessionId, itemId)
          : params.action === 'dismiss'
            ? mirror.dismiss(sessionId, itemId)
            : await mirror.deleteFromSlack(sessionId, itemId)
      return { ok }
    }
  }),
  defineMethod({
    name: 'connector.slackMirror.status',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: ConnectorSlackMirrorStatus,
    handler: async (
      params,
      context
    ): Promise<RpcResultByMethod['connector.slackMirror.status']> => {
      ownerOnly(context, REFUSAL)
      return { status: await requireMirror(context.runtime).status(params.sessionId) }
    }
  })
]

import {
  KnowledgeContextParams,
  KnowledgeConfigureParams,
  KnowledgeQueryParams,
  KnowledgeOpenRecordParams
} from '../../../../shared/rpc-contract/knowledge-params'
import { knowledgeBindingSchema } from '../../../../shared/knowledge/knowledge-binding'
import { botOfHomeWorkspace } from '../../../../shared/bots/bot-homes'
import { knowledgeRuntime } from '../../../knowledge/knowledge-runtime'
import { getPluginServiceForRpc } from './plugins/plugin-rpc-slots'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../core'
import { isAgentRpcCaller } from '../callers/rpc-caller-identity'

function operator(
  context: RpcContext,
  workspaceId: string,
  capability: 'knowledge:read' | 'knowledge:configure'
) {
  context.runtime.bots.assertEnabled()
  if (
    context.callerScope?.kind === 'bot-share' ||
    (isAgentRpcCaller(context.caller) && !context.plugin)
  ) {
    throw new InvalidArgumentError(
      'Private Knowledge browsing and configuration require the owner’s Orca view'
    )
  }
  const bot = botOfHomeWorkspace(context.runtime.bots.list(), workspaceId)
  if (!bot) {
    throw new InvalidArgumentError('Open a bot to configure or browse Knowledge')
  }
  const assertCurrent = () => {
    context.signal?.throwIfAborted()
    context.runtime.bots.assertEnabled()
    context.plugin?.assertActive?.()
    if (
      !context.runtime.bots
        .list()
        .some(
          (current) => current.id === bot.id && current.folderWorkspaceId === bot.folderWorkspaceId
        )
    ) {
      throw new InvalidArgumentError('The selected bot is no longer available')
    }
    if (context.plugin) {
      const plugin = getPluginServiceForRpc()?.findApprovedPlugin(context.plugin.key)
      if (!plugin?.manifest.capabilities.some((entry) => entry.kind === capability)) {
        throw new InvalidArgumentError('The Knowledge plugin is disabled or lacks permission')
      }
    }
  }
  assertCurrent()
  return {
    bot,
    ...knowledgeRuntime(),
    authority: {
      audience: { kind: 'operator' as const, botId: bot.id },
      writesEnabled: false,
      assertCurrent,
      signal: context.signal
    }
  }
}

export const BOT_KNOWLEDGE_METHODS = [
  defineMethod({
    name: 'bots.knowledge.recordLocation',
    permission: 'workspace',
    share: 'not-shared',
    params: KnowledgeOpenRecordParams,
    handler: async ({ workspaceId, input }, context) => {
      const target = operator(context, workspaceId, 'knowledge:read')
      if (input.botId !== target.bot.id) {
        throw new InvalidArgumentError('The selected bot changed; refresh Knowledge before opening')
      }
      return target.worker.call(
        { operation: 'recordLocation', registryDirectory: target.registryDirectory, input },
        target.authority
      )
    }
  }),
  defineMethod({
    name: 'bots.knowledge.context',
    permission: 'workspace',
    share: 'not-shared',
    params: KnowledgeContextParams,
    handler: async ({ workspaceId }, context) => {
      const target = operator(context, workspaceId, 'knowledge:read')
      const binding = await target.worker.call(
        { operation: 'binding', registryDirectory: target.registryDirectory },
        target.authority
      )
      return {
        bot: { id: target.bot.id, name: target.bot.name },
        binding: knowledgeBindingSchema.nullable().parse(binding)
      }
    }
  }),
  defineMethod({
    name: 'bots.knowledge.configure',
    permission: 'workspace',
    share: 'not-shared',
    params: KnowledgeConfigureParams,
    handler: async ({ workspaceId, input }, context) => {
      const target = operator(context, workspaceId, 'knowledge:configure')
      if (input.botId !== target.bot.id) {
        throw new InvalidArgumentError('The selected bot changed; refresh Knowledge before saving')
      }
      return target.worker.call(
        { operation: 'configure', registryDirectory: target.registryDirectory, input },
        target.authority
      )
    }
  }),
  defineMethod({
    name: 'bots.knowledge.query',
    permission: 'workspace',
    share: 'not-shared',
    params: KnowledgeQueryParams,
    handler: async ({ workspaceId, input }, context) => {
      const target = operator(context, workspaceId, 'knowledge:read')
      if (input.botId !== target.bot.id) {
        throw new InvalidArgumentError(
          'The selected bot changed; refresh Knowledge before browsing'
        )
      }
      return target.worker.call(
        { operation: 'query', registryDirectory: target.registryDirectory, input: input.query },
        target.authority
      )
    }
  })
]

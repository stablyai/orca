import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import {
  PLUGIN_HOST_API,
  type PluginHostMethodSpec
} from '../../../../shared/plugins/workers/plugin-host-api'
import {
  bind,
  type BoundPluginHostMethod,
  type PluginHostMethodContext
} from './plugin-host-method-bind'
import { pluginHostRpc as rpc } from './plugin-host-runtime-call'
import { PluginHostCallError } from './plugin-host-call-scope'

const api = PLUGIN_HOST_API

const botsListAnswer = lazyZodSchema(() =>
  z.object({ bots: z.array(z.object({ id: z.string(), name: z.string() })) })
)

function call(ctx: PluginHostMethodContext, method: string, params: unknown): Promise<unknown> {
  return rpc(ctx.services)(method, params, ctx.scope.signal ? { signal: ctx.scope.signal } : {})
}

/** `--bot`'s lookup in the CLI: an id, else a name in any case. */
async function botId(ctx: PluginHostMethodContext, selector: string): Promise<string> {
  const { bots } = botsListAnswer.parse(await call(ctx, 'bots.list', undefined))
  const key = selector.toLowerCase()
  const bot =
    bots.find((entry) => entry.id === selector) ??
    bots.find((entry) => entry.name.toLowerCase() === key)
  if (!bot) {
    throw new PluginHostCallError('action_failed', 'no bot has this id or name')
  }
  return bot.id
}

/**
 * The runtime method the `orca` CLI calls for the same read, run in process, its answer passed on
 * as the CLI prints it. Plugin params never carry a caller (terminal handle or chat): strict
 * params refuse one, so a plugin never reads as an agent.
 */
function read<P extends z.ZodType>(
  // Any result schema: bind checks the answer against it before the plugin sees it.
  spec: PluginHostMethodSpec<P, z.ZodType>,
  method: string,
  runtimeParams: (params: z.output<P>, ctx: PluginHostMethodContext) => unknown
): BoundPluginHostMethod {
  return bind(spec, async (params, ctx) =>
    call(ctx, method, (await runtimeParams(params, ctx)) ?? {})
  )
}

export const PLUGIN_AGENT_WORK_READ_HANDLERS = {
  // No snapshot id: whole rows with exact activity, as the CLI reads them.
  'workspace.ps': read(api['workspace.ps'], 'worktree.ps', (params) => params),
  'bot.listItems': read(api['bot.listItems'], 'bots.items.list', async ({ bot, ...rest }, ctx) => ({
    ...rest,
    botId: await botId(ctx, bot)
  })),
  'bot.listWork': read(api['bot.listWork'], 'bots.work.list', async ({ bot }, ctx) => ({
    botId: await botId(ctx, bot)
  })),
  'bot.listChats': read(api['bot.listChats'], 'bots.chats', async ({ bot, ...rest }, ctx) => ({
    ...rest,
    botId: await botId(ctx, bot)
  })),
  'orchestration.listRuns': read(
    api['orchestration.listRuns'],
    'orchestration.runList',
    (params) => params
  ),
  'orchestration.listTasks': read(
    api['orchestration.listTasks'],
    'orchestration.taskList',
    (params) => params
  ),
  'orchestration.listWorkers': read(
    api['orchestration.listWorkers'],
    'orchestration.workerList',
    (params) => ({ ...params, paginate: true })
  ),
  'orchestration.listGates': read(
    api['orchestration.listGates'],
    'orchestration.gateList',
    (params) => params
  ),
  'orchestration.inbox': read(api['orchestration.inbox'], 'orchestration.inbox', (params) => params)
} satisfies Record<string, BoundPluginHostMethod>

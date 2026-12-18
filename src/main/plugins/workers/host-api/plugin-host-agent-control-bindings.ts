import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { PLUGIN_HOST_API } from '../../../../shared/plugins/workers/plugin-host-api'
import { structuredSessionIdFromNotificationPane } from '../../../../shared/agent-session/view/structured-session-notification-pane'
import {
  bind,
  type BoundPluginHostMethod,
  type PluginHostMethodContext
} from './plugin-host-method-bind'
import { PluginHostCallError } from './plugin-host-call-scope'
import { pluginHostEffect as effect } from './plugin-host-runtime-call'

const commandAnswer = lazyZodSchema(() =>
  z.discriminatedUnion('status', [
    z.object({
      status: z.literal('done'),
      state: z.enum(['completed', 'started', 'queued', 'unknown'])
    }),
    z.object({ status: z.literal('refused'), message: z.string() })
  ])
)

/** Runs `agent.clear` or `agent.compact` on the chat a pane shows; the runtime's refusal wording
 *  goes to the plugin's log, never to the plugin. */
async function runChatCommand(
  command: 'clear' | 'compact',
  paneKey: string,
  ctx: PluginHostMethodContext
): Promise<{ status: 'done' | 'unconfirmed' | 'refused' }> {
  // A chat's pane names its first session, which is the chat's Orca session ID across /clear.
  const id = structuredSessionIdFromNotificationPane(paneKey)
  if (!id) {
    throw new PluginHostCallError('action_failed', 'this pane shows no chat')
  }
  const answer = commandAnswer.parse(await effect(ctx, `agent.${command}`, { id }))
  if (answer.status === 'refused') {
    ctx.scope.log?.(`agent.${command}: ${answer.message}`)
    return { status: 'refused' }
  }
  // Only a committed clear is done; a compaction that started or queued finishes later.
  return { status: answer.state === 'completed' ? 'done' : 'unconfirmed' }
}

export const PLUGIN_AGENT_CONTROL_HANDLERS = {
  'agent.clear': bind(PLUGIN_HOST_API['agent.clear'], ({ paneKey }, ctx) =>
    runChatCommand('clear', paneKey, ctx)
  ),
  'agent.compact': bind(PLUGIN_HOST_API['agent.compact'], ({ paneKey }, ctx) =>
    runChatCommand('compact', paneKey, ctx)
  )
} satisfies Record<string, BoundPluginHostMethod>

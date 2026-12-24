import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { PLUGIN_HOST_API } from '../../../../shared/plugins/workers/plugin-host-api'
import { bind, type BoundPluginHostMethod } from './plugin-host-method-bind'
import {
  pluginHostEffect as effect,
  pluginHostRenderer as renderer
} from './plugin-host-runtime-call'

const agentFocusAnswer = lazyZodSchema(() =>
  z.object({
    focused: z.boolean(),
    scrolledToMessage: z.boolean()
  })
)

export const PLUGIN_AGENT_FOCUS_HANDLERS = {
  'agent.focus': bind(PLUGIN_HOST_API['agent.focus'], async ({ sessionId, messageId }, ctx) => {
    // Focus means Orca's window; headless serve has none to show.
    renderer(ctx.services)
    const answer = await effect(ctx, 'agent.focus', {
      id: sessionId,
      ...(messageId ? { messageId } : {}),
      // This window only: paired phones and other clients are not steered by a plugin.
      navigation: 'host'
    })
    const parsed = agentFocusAnswer.parse(answer)
    return {
      focused: parsed.focused,
      scrolledToMessage: parsed.focused && parsed.scrolledToMessage
    }
  })
} satisfies Record<string, BoundPluginHostMethod>

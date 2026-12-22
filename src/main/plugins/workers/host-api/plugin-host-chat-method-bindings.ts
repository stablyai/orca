import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { PLUGIN_HOST_API } from '../../../../shared/plugins/workers/plugin-host-api'
import { bind, type BoundPluginHostMethod } from './plugin-host-method-bind'
import {
  pluginHostEffect as effect,
  pluginHostRenderer as renderer
} from './plugin-host-runtime-call'

const chatFocusAnswer = lazyZodSchema(() =>
  z.object({ focus: z.object({ navigated: z.boolean() }) })
)

export const PLUGIN_CHAT_ACTION_HANDLERS = {
  'chat.focus': bind(PLUGIN_HOST_API['chat.focus'], async ({ sessionId }, ctx) => {
    // Focus means Orca's window; headless serve has none to show.
    renderer(ctx.services)
    const answer = await effect(ctx, 'agentSession.focus', {
      sessionId,
      // This window only: paired phones and other clients are not steered by a plugin.
      navigation: 'host'
    })
    return { focused: chatFocusAnswer.parse(answer).focus.navigated }
  })
} satisfies Record<string, BoundPluginHostMethod>

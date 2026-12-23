import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { PLUGIN_HOST_API } from '../../../../shared/plugins/workers/plugin-host-api'
import { bind, type BoundPluginHostMethod } from './plugin-host-method-bind'
import {
  pluginHostEffect as effect,
  pluginHostRenderer as renderer
} from './plugin-host-runtime-call'

// The parts of the runtime answer the method reads; anything else is dropped.
const agentOpenAnswer = lazyZodSchema(() =>
  z.object({
    orcaSessionId: z.string(),
    kind: z.enum(['chat', 'terminal']),
    focused: z.boolean()
  })
)

export const PLUGIN_AGENT_OPEN_HANDLERS = {
  'agent.open': bind(PLUGIN_HOST_API['agent.open'], async ({ orcaSessionId }, ctx) => {
    // Showing an agent means Orca's window; headless serve has none.
    renderer(ctx.services)
    // `focus` can bring forward the local window that owns the agent's tab: the runtime never moves a
    // window for a paired phone or another client.
    return agentOpenAnswer.parse(
      await effect(ctx, 'agent.open', { id: orcaSessionId, focus: true })
    )
  })
} satisfies Record<string, BoundPluginHostMethod>

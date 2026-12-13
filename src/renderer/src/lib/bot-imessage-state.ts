import { connectorHostCall } from './bot-connector-host-calls'
import { createConnectorHostState } from './connector-host-state'

export const imessageState = createConnectorHostState<string | null>({
  loading: null,
  ask: async (hostId) => {
    const result = await connectorHostCall<string | null>(hostId, 'bots.imessage.setup', {
      action: 'state'
    })
    return result.ok ? result.value : null
  },
  shape: (id) => id,
  returnUrl: () => null
})

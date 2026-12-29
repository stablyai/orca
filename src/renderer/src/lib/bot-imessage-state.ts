import type { IMessageCard } from '../../../shared/connector-imessage-contract'
import { connectorHostCall } from './bot-connector-host-calls'
import { createConnectorHostState } from './connector-host-state'

export const imessageState = createConnectorHostState<IMessageCard | null>({
  loading: null,
  followBotsSettings: () => true,
  ask: async (hostId) => {
    const result = await connectorHostCall<'bots.imessage.setup', IMessageCard | null>(
      hostId,
      'bots.imessage.setup',
      {
        action: 'state'
      }
    )
    return result.ok ? result.value : null
  },
  shape: (card) => card?.generation ?? null,
  returnUrl: () => null
})

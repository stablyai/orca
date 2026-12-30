import { Plug } from 'lucide-react'
import type {
  ConnectorPluginApp,
  ConnectorPluginClaim
} from '#shared/connector-bot-plugin-contract'
import { createConnectorSetupMount } from '../connectors/connector-setup-mount'

export const PLUGIN_BRAND = { id: 'plugin', Icon: Plug } as const

/** `accountId`: a new login for that account. `claim`: straight to its pair code. */
export const pluginSetup = createConnectorSetupMount<{
  app: ConnectorPluginApp
  accountId?: string
  claim?: Extract<ConnectorPluginClaim, { status: 'pending' }>
}>()

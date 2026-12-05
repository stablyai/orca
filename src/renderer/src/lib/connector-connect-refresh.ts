import { refreshBotGitHub } from './bot-github-state'
import { refreshBotLinear } from './bot-linear-state'
import { refreshConnectorLinks } from './connector-links-state'
import { refreshBotCliq } from './bot-cliq-state'
import type { ConnectorConnectSource } from '../../../shared/connectors/connector-cloud-contract'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'

// What a trip's link changes on the host: its linked accounts, and Linear's, GitHub's or Cliq's own state.
export const REFRESH: Record<
  ConnectorConnectSource,
  (hostId: ExecutionHostId) => Promise<unknown>
> = {
  linear: (hostId) => Promise.all([refreshBotLinear(hostId), refreshConnectorLinks(hostId)]),
  github: (hostId) => Promise.all([refreshBotGitHub(hostId), refreshConnectorLinks(hostId)]),
  slack: refreshConnectorLinks,
  cliq: refreshBotCliq
}

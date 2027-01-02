import type { RpcContext } from '../../../core'
import { JIRA_REFUSED_SITES_CLIENT_CAPABILITY } from '#shared/jira/jira-client-capabilities'

// An older client reads a refused site as connected, so it would never offer to connect it again.
export const jiraStatusOptions = ({
  clientKind,
  clientCapabilities
}: Pick<RpcContext, 'clientKind' | 'clientCapabilities'>) => ({
  hideRefused:
    clientKind !== undefined &&
    clientCapabilities?.includes(JIRA_REFUSED_SITES_CLIENT_CAPABILITY) !== true
})

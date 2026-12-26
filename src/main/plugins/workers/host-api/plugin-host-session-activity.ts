import { isNativeLocalLocation } from '../../../../shared/execution-host/execution-host'
import { PLUGIN_HOST_API } from '../../../../shared/plugins/workers/plugin-host-api'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { bind } from './plugin-host-method-bind'

export const PLUGIN_SESSION_ACTIVITY_HANDLERS = {
  'agent.readSessionActivity': bind(
    PLUGIN_HOST_API['agent.readSessionActivity'],
    async ({ orcaSessionId }) => {
      const record = getStructuredAgentSessionHost()?.deps.store.getRecord(orcaSessionId)
      const createdAt = record?.createdAt
      return {
        createdAt:
          record !== undefined &&
          record !== null &&
          isNativeLocalLocation(record.location) &&
          Number.isSafeInteger(createdAt) &&
          createdAt !== undefined &&
          createdAt >= 0
            ? createdAt
            : null
      }
    }
  )
}

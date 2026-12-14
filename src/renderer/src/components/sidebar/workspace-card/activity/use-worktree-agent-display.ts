import { shallow } from '@/store/shallow'
import { useAppStoreKeys3 } from '@/store/use-app-store-keys'
import { DEFAULT_AGENT_ACTIVITY_DISPLAY_MODE } from '../../../../../../shared/agent-status/presentation/agent-activity-display-mode'

export function useWorktreeAgentDisplay() {
  return useAppStoreKeys3(
    'agentActivityDisplayMode',
    'showAgentModels',
    'showAgentLastResponse',
    (agentActivityDisplayMode, showAgentModels, showAgentLastResponse) => ({
      agentActivityDisplayMode: agentActivityDisplayMode ?? DEFAULT_AGENT_ACTIVITY_DISPLAY_MODE,
      showAgentModels: showAgentModels === true,
      showAgentLastResponse: showAgentLastResponse !== false
    }),
    shallow
  )
}

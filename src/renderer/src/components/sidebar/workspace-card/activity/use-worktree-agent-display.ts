import { shallow } from '@/store/shallow'
import { useAppStoreKeys2 } from '@/store/use-app-store-keys'
import { DEFAULT_AGENT_ACTIVITY_DISPLAY_MODE } from '../../../../../../shared/agent-status/presentation/agent-activity-display-mode'

export function useWorktreeAgentDisplay() {
  return useAppStoreKeys2(
    'agentActivityDisplayMode',
    'showAgentModels',
    (agentActivityDisplayMode, showAgentModels) => ({
      agentActivityDisplayMode: agentActivityDisplayMode ?? DEFAULT_AGENT_ACTIVITY_DISPLAY_MODE,
      showAgentModels: showAgentModels === true
    }),
    shallow
  )
}

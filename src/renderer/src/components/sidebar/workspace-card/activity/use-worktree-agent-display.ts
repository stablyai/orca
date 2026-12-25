import { useAppStoreFields } from '@/store/use-app-store-keys'
import { useShallow } from '@/store/shallow'
import { DEFAULT_AGENT_ACTIVITY_DISPLAY_MODE } from '../../../../../../shared/agent-status/presentation/agent-activity-display-mode'

export function useWorktreeAgentDisplay() {
  return useAppStoreFields(
    ['agentActivityDisplayMode', 'showAgentModels'],
    useShallow(({ agentActivityDisplayMode, showAgentModels }) => ({
      agentActivityDisplayMode: agentActivityDisplayMode ?? DEFAULT_AGENT_ACTIVITY_DISPLAY_MODE,
      showAgentModels: showAgentModels === true
    }))
  )
}

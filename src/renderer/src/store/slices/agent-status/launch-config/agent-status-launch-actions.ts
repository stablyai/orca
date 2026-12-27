import type { AgentStatusSlice } from '../contracts/agent-status-slice-contract'
import type { AgentStatusRuntime } from '../status-ownership/agent-status-runtime'
import type { AgentLaunchConfigRegistryEntry } from '../contracts/agent-status-contract'
import { copyLaunchConfig } from '../../../../../../shared/agent-session/lifecycle/resume/agent-resume-record-from-status'
import {
  getLaunchConfigForEntry,
  launchConfigRegistryEntriesEqual,
  normalizeLaunchConfigRegistrationMetadata
} from './agent-status-launch-config'

export function createAgentStatusLaunchActions(
  runtime: AgentStatusRuntime
): Pick<
  AgentStatusSlice,
  'registerAgentLaunchConfig' | 'getAgentLaunchConfigForStatusEntry' | 'clearAgentLaunchConfig'
> {
  const { get, set } = runtime
  return {
    // Why: a registration names no session, so the saved row waits for one to report this launch.
    registerAgentLaunchConfig: (paneKey, launchConfig, metadata) => {
      set((s) => {
        const nextRegistryEntry: AgentLaunchConfigRegistryEntry = {
          launchConfig: copyLaunchConfig(launchConfig),
          registeredAt: Date.now(),
          identity: normalizeLaunchConfigRegistrationMetadata(paneKey, metadata)
        }
        if (
          launchConfigRegistryEntriesEqual(s.agentLaunchConfigByPaneKey[paneKey], nextRegistryEntry)
        ) {
          return s
        }
        return {
          agentLaunchConfigByPaneKey: {
            ...s.agentLaunchConfigByPaneKey,
            [paneKey]: nextRegistryEntry
          }
        }
      })
    },
    getAgentLaunchConfigForStatusEntry: (entry) => getLaunchConfigForEntry(get(), entry),
    clearAgentLaunchConfig: (paneKey) => {
      set((s) => {
        if (!(paneKey in s.agentLaunchConfigByPaneKey)) {
          return s
        }
        const nextLaunchConfigs = { ...s.agentLaunchConfigByPaneKey }
        delete nextLaunchConfigs[paneKey]
        return { agentLaunchConfigByPaneKey: nextLaunchConfigs }
      })
    }
  }
}

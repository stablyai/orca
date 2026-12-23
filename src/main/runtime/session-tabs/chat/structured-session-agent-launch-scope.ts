import type { OrcaRuntimeWithRestoreStructuredAgentSessionTabsOnce } from './structured-session-tab-restoration'

export type AgentLaunchScope = Parameters<
  OrcaRuntimeWithRestoreStructuredAgentSessionTabsOnce['getAgentLaunchPlatformForWorkspace']
>[0]

import type { AgentCliVersionReader } from '../../agent-launch/preflight/agent-cli-version-probe'
import type { ProviderProcessLaunch } from '../../provider-process/provider-process-launch'
import type { AcpAgentConnectionOptions } from '../process/acp-agent-connection'
import type { AcpLaunchInvocationDeps } from '../launch/acp-launch-invocation'
import type { resolveNativeChatVisualsSkillLocation } from '../../native-chat/conversation-files/native-chat-visuals-skill-location'
import type { StructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import type { AcpDiscoveryConnection } from './acp-session-discovery'

export type AcpAtRestCommandDeps = AcpLaunchInvocationDeps & {
  resolveWorkspacePath: (workspaceId: string) => Promise<string>
  probeVersion?: AgentCliVersionReader
  connect?: (
    launch: ProviderProcessLaunch,
    options: AcpAgentConnectionOptions
  ) => AcpDiscoveryConnection
  resolveVisualsSkill?: typeof resolveNativeChatVisualsSkillLocation
  logger?: StructuredAgentSessionLogger
  isWindowsProcessStartTimeAvailable?: () => boolean
}

import type { AgentSessionJournalIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { StructuredChatWorkspaceTrust } from '../../../agent-launch/trust/agent-workspace-trust-spawn'
import type { ReadOnlySessionMode } from '../../../bots/bot-look-around-policy'
import { SessionMcpTools } from '../../../mcp-servers/session-mcp-tools'
import { NO_LINKED_SKILLS } from '../../../native-chat/native-chat-skill-roots'
import {
  claudeStructuredLaunchPart,
  type ClaudeStructuredLaunchPartDeps
} from './claude-structured-launch-resolution'
import { withClaudeWorkspaceTrust } from './claude-structured-workspace-trust'

/** Resolve a Claude launch for `record` in `cwd` with inert launch inputs; `deps` overrides the defaults. */
export function resolveClaudeLaunchPartFixture(
  record: AgentSessionRecord,
  launch: {
    cwd: string
    providerHandle: AgentSessionJournalIdentity['providerHandle']
    readOnly?: ReadOnlySessionMode | null
    tools?: SessionMcpTools
    copyEnv?: Record<string, string>
    workspaceTrust?: StructuredChatWorkspaceTrust
  },
  deps: Partial<ClaudeStructuredLaunchPartDeps> = {}
) {
  const part = claudeStructuredLaunchPart({
    resolveLaunchArgs: () => [],
    resolveCommand: () => ({ command: '/usr/bin/claude', prefixArgs: [] }),
    resolveAuthPolicy: () => ({ account: 'system', env: {} }),
    ...deps
  })
  return withClaudeWorkspaceTrust(part, launch.workspaceTrust)(
    {
      record,
      launchDirectory: async () => launch.cwd,
      baseEnvironment: async () => ({}),
      launchEnv: () => launch.copyEnv ?? {},
      ...(launch.copyEnv
        ? {
            copy: {
              launchArgs: [],
              resolveCommand: () => ({ command: '/usr/bin/claude', prefixArgs: [] })
            }
          }
        : {}),
      environment: async () => ({}),
      visuals: async () => null,
      instructions: async () => null,
      toolServers: async () => launch.tools ?? SessionMcpTools.none,
      linkedSkills: async () => NO_LINKED_SKILLS,
      ownSkills: async () => [],
      linkedSkillsRefused: () => {},
      commandSettings: () => ({ agentDefaultEnv: { claude: launch.copyEnv } }),
      readOnly: launch.readOnly ?? null,
      toolFree: false
    },
    {
      sessionId: record.sessionId,
      workspaceId: record.location.workspaceId,
      hostId: record.location.executionHostId,
      agent: 'claude',
      providerHandle: launch.providerHandle
    }
  )
}

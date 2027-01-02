import { join } from 'node:path'
import {
  agentWithLocalSettings,
  type CloudChatAgent
} from '#shared/agent-launch/cloud/cloud-chat-agent'
import { agentSessionSetupFor } from '#shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import {
  directoryAccountBinding,
  type AcpAccountBinding
} from '../../acp/launch/acp-account-binding'
import type { AcpLaunchSpec } from '../../acp/launch/acp-launch-contract'
import { claudeConfigDirEnvPatch } from '../../claude/structured/launch/claude-config-dir-pin'
import { CLOUD_CHAT_ACP_DIALECT } from './cloud-chat-acp-dialect'

/** Resolves the user's own CLI; `withCloudChatBridge` then runs it for every message. */
function cloudChatLaunchSpec(vendor: {
  agent: CloudChatAgent
  command: string
  name: string
  account: AcpAccountBinding
  /** The release checked live to start, continue and read cloud conversations. */
  minimumVersion: string
}): AcpLaunchSpec {
  return {
    agent: vendor.agent,
    command: vendor.command,
    args: () => [],
    env: {},
    dialect: CLOUD_CHAT_ACP_DIALECT,
    loginCommand: agentSessionSetupFor(agentWithLocalSettings(vendor.agent))?.loginCommand ?? [],
    account: vendor.account,
    installDirectories: () => [],
    minimumVersions: [vendor.minimumVersion],
    modelDiscovery: {
      kind: 'unavailable',
      reason: `${vendor.name} picks the model of a cloud chat`
    },
    botToolsOff: `${vendor.name} cloud chats can't reach the tools on this computer`,
    blockedWithFullAccess: 'cloudChatBlocked',
    transcriptImport: null,
    // Cloud conversations stay out of the history and resume commands on this computer.
    sessionHistory: {
      rowAgents: [],
      rowSessionId: (link) => link.handle.nativeId,
      parseResumeArgs: () => null
    },
    // A naming task would leave a cloud conversation of its own in the user's account.
    keepsEverySession: true,
    resumePreference: 'resume'
  }
}

const claudeHome = directoryAccountBinding('CLAUDE_CONFIG_DIR', (homePath) =>
  join(homePath, '.claude')
)

export const CLOUD_CHAT_LAUNCH_SPECS: readonly AcpLaunchSpec[] = [
  cloudChatLaunchSpec({
    agent: 'claude-cloud',
    command: 'claude',
    name: 'Claude',
    account: {
      ...claudeHome,
      // Naming even the default folder makes Claude look for another sign-in.
      environment: (home, env) => ({
        ...env,
        ...claudeConfigDirEnvPatch(claudeHome.environment(home, {}).CLAUDE_CONFIG_DIR ?? '', {
          env: { ...process.env, ...env }
        })
      })
    },
    minimumVersion: '2.1.358'
  }),
  cloudChatLaunchSpec({
    agent: 'codex-cloud',
    command: 'codex',
    name: 'Codex',
    account: directoryAccountBinding('CODEX_HOME', (homePath) => join(homePath, '.codex')),
    minimumVersion: '0.178.0'
  })
]

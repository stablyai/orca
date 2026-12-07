import { join } from 'node:path'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { CODEBUDDY_ACP_DIALECT } from '../acp/acp-dialects/codebuddy-dialect'
import { directoryAccountBinding, type AcpAccountBinding } from '../acp/launch/acp-account-binding'
import { deliverCodeBuddyInstructions } from '../acp/launch/acp-instructions'
import { agentSessionSetupFor } from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import type { StructuredAgentSessionHistory } from '../native-chat/conversation-adoption/structured-agent-cli-conversations'
import { parseClaudeResumeArgs } from '../claude/claude-cli-conversations'

// CodeBuddy CN keeps sessions under `$CODEBUDDY_CN_CONFIG_DIR` (default `~/.codebuddy-cn`);
// Session History does not scan `codebuddy-cn` rows yet, while `resumeAgents` still guards
// terminal resumes.
const CODEBUDDY_CN_SESSION_HISTORY: StructuredAgentSessionHistory = {
  rowAgents: [],
  resumeAgents: ['codebuddy-cn'],
  rowSessionId: (link) => link.handle.nativeId,
  parseResumeArgs: parseClaudeResumeArgs
}

const configDirectory = directoryAccountBinding('CODEBUDDY_CN_CONFIG_DIR', (homePath) =>
  join(homePath, '.codebuddy-cn')
)

// CodeBuddy CN shares the `codebuddy` binary, which reads `CODEBUDDY_CONFIG_DIR`; pinning
// `CODEBUDDY_CN_CONFIG_DIR` keeps shell-level `CODEBUDDY_CONFIG_DIR` isolated while mapping the
// resolved folder onto `CODEBUDDY_CONFIG_DIR` for the spawned process.
const CODEBUDDY_CN_ACCOUNT: AcpAccountBinding = {
  pin: {
    accountHomeVariable: 'CODEBUDDY_CN_CONFIG_DIR',
    launchVariables: ['CODEBUDDY_CONFIG_DIR']
  },
  resolve: configDirectory.resolve,
  environment: (home, env) => {
    const pinned = configDirectory.environment(home, env)
    return { ...pinned, CODEBUDDY_CONFIG_DIR: pinned.CODEBUDDY_CN_CONFIG_DIR }
  }
}

export const CODEBUDDY_CN_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'codebuddy-cn',
  command: 'codebuddy',
  args: () => ['--acp'],
  env: {},
  dialect: CODEBUDDY_ACP_DIALECT,
  loginCommand: agentSessionSetupFor('codebuddy-cn')?.loginCommand ?? [],
  account: CODEBUDDY_CN_ACCOUNT,
  // The native installer's default location.
  installDirectories: ({ homePath }) => [join(homePath, '.local', 'bin')],
  // 2.121.0 added the Full Access mode Orca's full access selects.
  minimumVersions: ['2.121.0'],
  // Its Bypass Permissions mode still asks before risky commands; Full Access asks nothing.
  permissionModeConfig: {
    values: {
      ask: 'default',
      'accept-edits': 'acceptEdits',
      auto: 'auto',
      'full-access': 'fullAccess'
    }
  },
  // Only a session lists models, and CodeBuddy cannot delete a listing session.
  modelDiscovery: {
    kind: 'unavailable',
    reason: 'CodeBuddy lists its models only inside a session it cannot delete'
  },
  instructions: deliverCodeBuddyInstructions,
  instructionsInWorkspace: true,
  compaction: true,
  compactionInstructions: true,
  transcriptImport: null,
  sessionHistory: CODEBUDDY_CN_SESSION_HISTORY,
  // No session/delete: a naming task's session would land in the user's CodeBuddy history.
  keepsEverySession: true
}

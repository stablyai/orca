import { homedir } from 'node:os'
import { join } from 'node:path'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { QODER_ACP_DIALECT } from '../acp/acp-dialects/qoder-dialect'
import { directoryAccountBinding, type AcpAccountBinding } from '../acp/launch/acp-account-binding'
import { deliverQoderInstructions } from '../acp/launch/acp-instructions'
import { loadQoderSkillRoots } from '../acp/launch/acp-skill-roots'
import { agentSessionSetupFor } from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import type { StructuredAgentSessionHistory } from '../native-chat/conversation-adoption/structured-agent-cli-conversations'
import { parseClaudeResumeArgs } from '../claude/claude-cli-conversations'
import { getActiveQoderManagedConfigDir } from '../qoder-accounts/service'

// Chats and terminals share Qoder's session store, which Session History lists. Its resume and
// fork flags match Claude Code's (`-c`/`--continue`, `-r`/`--resume`, `--fork-session`).
const QODER_SESSION_HISTORY: StructuredAgentSessionHistory = {
  rowAgents: ['qoder'],
  rowSessionId: (link) => link.handle.nativeId,
  parseResumeArgs: parseClaudeResumeArgs
}

const configDirectory = directoryAccountBinding('QODER_CONFIG_DIR', (homePath) =>
  join(homePath, '.qoder')
)

// Leave QODER_CONFIG_DIR unset on the default ~/.qoder folder so Qoder keeps its native layout.
const QODER_ACCOUNT: AcpAccountBinding = {
  ...configDirectory,
  resolve: async (input) => {
    if (!input.launchEnv.QODER_CONFIG_DIR?.trim()) {
      const managedConfigDir = getActiveQoderManagedConfigDir()
      if (managedConfigDir) {
        return { variable: 'QODER_CONFIG_DIR', path: managedConfigDir }
      }
    }
    return configDirectory.resolve(input)
  },
  environment: (home, env) => {
    const pinned = configDirectory.environment(home, env)
    const defaultFolder = join(homedir(), '.qoder')
    return env.QODER_CONFIG_DIR === undefined && pinned.QODER_CONFIG_DIR === defaultFolder
      ? env
      : pinned
  }
}

export const QODER_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'qoder',
  command: 'qodercli',
  args: ({ pluginDirs }) => ['--acp', ...pluginDirs.flatMap((dir) => ['--plugin-dir', dir])],
  env: {},
  dialect: QODER_ACP_DIALECT,
  historyCatchUp: 'user-message-id',
  loginCommand: agentSessionSetupFor('qoder')?.loginCommand ?? [],
  account: QODER_ACCOUNT,
  // The native installer links ~/.local/bin/qodercli to ~/.qoder/bin/qodercli/.
  installDirectories: ({ env, homePath }) =>
    process.platform === 'win32'
      ? [
          join(homePath, '.local', 'bin'),
          join(env.LOCALAPPDATA?.trim() || join(homePath, 'AppData', 'Local'), 'qoder', 'bin')
        ]
      : [join(homePath, '.local', 'bin'), join(homePath, '.qoder', 'bin', 'qodercli')],
  permissionModeConfig: {
    values: {
      ask: 'default',
      'accept-edits': 'acceptEdits',
      auto: 'auto',
      'full-access': 'yolo'
    }
  },
  // Session discovery lists the account's models and deletes its disposable session afterwards.
  modelDiscovery: { kind: 'session', listingNamesConfiguredModel: true },
  skillRoots: loadQoderSkillRoots,
  instructions: deliverQoderInstructions,
  botToolsOff: "Qoder CLI doesn't load the tools Orca passes to its chats",
  compaction: true,
  transcriptImport: null,
  sessionHistory: QODER_SESSION_HISTORY
}

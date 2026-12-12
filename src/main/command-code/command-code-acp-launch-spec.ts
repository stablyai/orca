import { homedir } from 'node:os'
import { join } from 'node:path'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { GENERIC_ACP_DIALECT } from '../acp/acp-dialects/acp-dialect'
import type { AcpAccountBinding } from '../acp/launch/acp-account-binding'
import { deliverCommandCodeInstructions } from './command-code-instructions'
import { agentSessionSetupFor } from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import { isLegacyAgentSessionAccountHome } from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { normalizeRuntimePathForComparison } from '../../shared/file-access/cross-platform-path'
import {
  resumeInvocationFromOptions,
  type StructuredAgentSessionHistory
} from '../native-chat/conversation-adoption/structured-agent-cli-conversations'

// Command Code has no Session History scanner; `--resume` and `--session` still guard terminal resumes.
const COMMAND_CODE_SESSION_HISTORY: StructuredAgentSessionHistory = {
  rowAgents: [],
  resumeAgents: ['command-code'],
  rowSessionId: (link) => link.handle.nativeId,
  parseResumeArgs: (args) =>
    resumeInvocationFromOptions(args, {
      targetless: ['-c', '--continue'],
      markers: ['-r', '--resume', '--session']
    })
}

const COMMAND_CODE_HOME_VARIABLE = 'COMMAND_CODE_HOME'

function commandCodeHome(env: Readonly<Record<string, string | undefined>>): string {
  return join(env.HOME?.trim() || env.USERPROFILE?.trim() || homedir(), '.commandcode')
}

// Command Code reads HOME/USERPROFILE itself and ignores COMMAND_CODE_HOME, so the recorded home must
// match the one each launch actually reads; a changed HOME rejects the reopen instead of switching login.
const COMMAND_CODE_ACCOUNT: AcpAccountBinding = {
  pin: { accountHomeVariable: COMMAND_CODE_HOME_VARIABLE },
  resolve: async ({ launchEnv }) => ({
    variable: COMMAND_CODE_HOME_VARIABLE,
    path: commandCodeHome(launchEnv)
  }),
  environment: (home, env) => {
    if (!isLegacyAgentSessionAccountHome(home) || home.variable !== COMMAND_CODE_HOME_VARIABLE) {
      throw new Error(`sessions of this agent pin ${COMMAND_CODE_HOME_VARIABLE}`)
    }
    const effectiveHome = env.HOME?.trim() || env.USERPROFILE?.trim()
    if (
      effectiveHome &&
      normalizeRuntimePathForComparison(join(effectiveHome, '.commandcode')) !==
        normalizeRuntimePathForComparison(home.path)
    ) {
      throw new Error('Command Code launched under a different HOME than its chat records')
    }
    return env
  }
}

export const COMMAND_CODE_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'command-code',
  command: 'command-code',
  // A staged update would otherwise replace the binary when the chat starts.
  args: () => ['--no-auto-update', 'acp'],
  env: {},
  dialect: GENERIC_ACP_DIALECT,
  loginCommand: agentSessionSetupFor('command-code')?.loginCommand ?? [],
  // The CLI keeps its state under `$HOME/.commandcode`; the pin records the home each launch reads.
  account: COMMAND_CODE_ACCOUNT,
  installDirectories: ({ homePath }) => [join(homePath, '.local', 'bin')],
  // `cmd acp` is present by 1.93.0; 1.96.1 is the release verified against Orca.
  minimumVersions: ['1.93.0'],
  // Its ACP server reports session modes instead of a mode config option, so Orca applies these
  // through session/set_mode. A reopen reports the enforced mode, so a matching one is not rewritten.
  permissionModeConfig: {
    values: {
      ask: 'default',
      'accept-edits': 'auto-accept',
      auto: 'dont-ask',
      'full-access': 'bypass'
    },
    reopenReportsEnforcedMode: true
  },
  // Only a session lists models; `--no-session` keeps the throwaway listing out of user history.
  modelDiscovery: {
    kind: 'session',
    listingNamesConfiguredModel: false,
    inPrivateFolder: true,
    listsOnDemand: true,
    argsInSessionFolder: (_folder, args) => ['--no-session', ...args]
  },
  modelConfigFiles: ({ homePath }) => [
    join(homePath, '.commandcode', 'config.json'),
    join(homePath, '.commandcode', 'providers.json'),
    join(homePath, '.commandcode', 'auth.json')
  ],
  instructions: deliverCommandCodeInstructions,
  compaction: true,
  transcriptImport: null,
  sessionHistory: COMMAND_CODE_SESSION_HISTORY,
  // No session/delete: a naming task's session would land in the user's Command Code history.
  keepsEverySession: true
}

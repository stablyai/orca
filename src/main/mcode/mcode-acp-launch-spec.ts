import { join } from 'node:path'
import type { AcpAccountBinding } from '../acp/launch/acp-account-binding'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { deliverAppendSystemPromptFileInstructions } from '../acp/launch/acp-instructions'
import { MCODE_DIALECT } from '../acp/acp-dialects/mcode-dialect'
import {
  resumeInvocationFromOptions,
  type StructuredAgentSessionHistory
} from '../native-chat/conversation-adoption/structured-agent-cli-conversations'
import { agentSessionSetupFor } from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import { isLegacyAgentSessionAccountHome } from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { resolveMcodeDataDir } from '../../shared/agent-launch/environment/mcode-data-dir'
import { mcodeConfigFile, readMcodeModelCatalog } from './mcode-model-catalog'

// Chats and terminals share mcode's session store and `mvs_*` ids.
const MCODE_SESSION_HISTORY: StructuredAgentSessionHistory = {
  rowAgents: [],
  resumeAgents: ['minimax-code'],
  rowSessionId: (link) => link.handle.nativeId,
  parseResumeArgs: (args) =>
    resumeInvocationFromOptions(args, { targetless: [], markers: ['--session'] })
}

/** mcode resolves MINIMAX_DATA_DIR, then its MAVIS_DATA_DIR alias, then ~/.minimax; pinning both
 *  keeps ACP sessions on the account home its launch environment selects. */
const MCODE_ACCOUNT: AcpAccountBinding = {
  pin: { accountHomeVariable: 'MINIMAX_DATA_DIR' },
  resolve: async ({ launchEnv }) => ({
    variable: 'MINIMAX_DATA_DIR',
    path: resolveMcodeDataDir({
      // Keep the cross-source priority: launch MINIMAX, saved MINIMAX, launch MAVIS, saved MAVIS.
      MINIMAX_DATA_DIR: launchEnv.MINIMAX_DATA_DIR?.trim() || process.env.MINIMAX_DATA_DIR,
      MAVIS_DATA_DIR: launchEnv.MAVIS_DATA_DIR?.trim() || process.env.MAVIS_DATA_DIR
    })
  }),
  environment: (home, env) => {
    if (!isLegacyAgentSessionAccountHome(home) || home.variable !== 'MINIMAX_DATA_DIR') {
      throw new Error('sessions of this agent pin MINIMAX_DATA_DIR')
    }
    return { ...env, MINIMAX_DATA_DIR: home.path, MAVIS_DATA_DIR: home.path }
  }
}

export const MCODE_LAUNCH_SPEC = {
  agent: 'minimax-code',
  command: 'mcode',
  args: () => ['acp'],
  env: {},
  dialect: MCODE_DIALECT,
  loginCommand: agentSessionSetupFor('minimax-code')?.loginCommand ?? [],
  account: MCODE_ACCOUNT,
  // 0.8.3 lists a session's models as `provider/model[#variant]` with `_meta["minimax-code/model"]`.
  minimumVersions: ['0.8.3'],
  installDirectories: ({ homePath }) => [
    join(homePath, '.minimax-code'),
    join(homePath, '.minimax-code', 'bin'),
    join(homePath, '.local', 'bin')
  ],
  permissionModeConfig: {
    values: { ask: 'default', auto: 'auto', 'full-access': 'bypassPermissions' },
    reopenReportsEnforcedMode: true,
    checkAutoOffered: true
  },
  compaction: true,
  // The listing reads config.yaml; it opens no session and no handshake.
  modelDiscovery: {
    kind: 'config',
    read: readMcodeModelCatalog,
    listingNamesConfiguredModel: true
  },
  modelConfigFiles: ({ env }) => [mcodeConfigFile(env)],
  instructions: deliverAppendSystemPromptFileInstructions,
  transcriptImport: null,
  sessionHistory: MCODE_SESSION_HISTORY,
  // No session/delete: a naming task's session would land in the user's mcode history.
  keepsEverySession: true,
  resumePreference: 'resume'
} satisfies AcpLaunchSpec

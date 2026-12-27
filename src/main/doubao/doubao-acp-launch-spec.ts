import { join } from 'node:path'
import type { AcpDialect } from '../acp/acp-dialects/acp-dialect'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { directoryAccountBinding } from '../acp/launch/acp-account-binding'
import { deliverAgentsMdInstructions } from '../acp/launch/acp-instructions'
import { agentSessionSetupFor } from '#shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import {
  resumeInvocationFromOptions,
  type StructuredAgentSessionHistory
} from '../native-chat/conversation-adoption/structured-agent-cli-conversations'

const DOUBAO_ACP_DIALECT: AcpDialect = {
  // Doubao exposes Permissions as a config selector without a category; its ACP modes are separate.
  permissionConfig: { category: 'permissions', defaultId: '_permissions' }
}

const DOUBAO_SESSION_HISTORY: StructuredAgentSessionHistory = {
  rowAgents: [],
  resumeAgents: ['doubao'],
  rowSessionId: (link) => link.handle.nativeId,
  parseResumeArgs: (args) =>
    resumeInvocationFromOptions(args, {
      targetless: ['-c', '--continue'],
      markers: ['-r', '--resume']
    })
}

export const DOUBAO_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'doubao',
  command: 'doubao',
  args: ({ fullAccess }) => [
    'acp',
    'serve',
    ...(fullAccess ? ['--permission-mode', 'bypass_permissions'] : [])
  ],
  env: {},
  dialect: DOUBAO_ACP_DIALECT,
  loginCommand: agentSessionSetupFor('doubao')?.loginCommand ?? [],
  account: directoryAccountBinding('DOUBAO_HOME', (homePath) => join(homePath, '.doubao')),
  installDirectories: ({ env, homePath }) =>
    process.platform === 'win32'
      ? [
          join(
            env.LOCALAPPDATA ?? join(homePath, 'AppData', 'Local'),
            'doubao_cli',
            'app',
            'current'
          ),
          join(env.APPDATA ?? join(homePath, 'AppData', 'Roaming'), 'npm')
        ]
      : [join(homePath, '.local', 'bin')],
  permissionModeConfig: {
    values: {
      ask: 'ask_always',
      auto: 'ask_risky',
      'full-access': 'always_allow'
    }
  },
  modelDiscovery: {
    kind: 'session',
    listingNamesConfiguredModel: false,
    listsOnDemand: true,
    inPrivateFolder: true,
    discardSession: async ({ sessionId, runAgent }) => {
      await runAgent(['delete', sessionId, '--yes'])
    }
  },
  instructions: deliverAgentsMdInstructions('Doubao CLI'),
  instructionsInWorkspace: true,
  keepsEverySession: true,
  transcriptImport: null,
  sessionHistory: DOUBAO_SESSION_HISTORY
}

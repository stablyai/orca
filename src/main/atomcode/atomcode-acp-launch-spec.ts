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

const ATOMCODE_ACP_DIALECT: AcpDialect = {}

const ATOMCODE_SESSION_HISTORY: StructuredAgentSessionHistory = {
  rowAgents: [],
  resumeAgents: ['atomcode'],
  rowSessionId: (link) => link.handle.nativeId,
  parseResumeArgs: (args) =>
    resumeInvocationFromOptions(args, {
      targetless: ['-c', '--continue'],
      markers: ['-r', '--resume']
    })
}

export const ATOMCODE_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'atomcode',
  command: 'atomcode',
  args: ({ fullAccess }) => [...(fullAccess ? ['--dangerously-skip-permissions'] : []), 'acp'],
  env: {},
  dialect: ATOMCODE_ACP_DIALECT,
  loginCommand: agentSessionSetupFor('atomcode')?.loginCommand ?? [],
  account: directoryAccountBinding('ATOMCODE_HOME', (homePath) => join(homePath, '.atomcode')),
  installDirectories: ({ env, homePath }) =>
    process.platform === 'win32'
      ? [
          join(env.LOCALAPPDATA ?? join(homePath, 'AppData', 'Local'), 'AtomCode'),
          join(env.APPDATA ?? join(homePath, 'AppData', 'Roaming'), 'npm')
        ]
      : [join(homePath, '.local', 'bin')],
  permissionModeConfig: {
    values: {
      ask: 'build',
      'accept-edits': 'accept_edits',
      'full-access': 'bypass'
    }
  },
  modelDiscovery: {
    kind: 'session',
    listingNamesConfiguredModel: false,
    listsOnDemand: true,
    inPrivateFolder: true
  },
  instructions: deliverAgentsMdInstructions('AtomCode'),
  instructionsInWorkspace: true,
  keepsEverySession: true,
  transcriptImport: null,
  sessionHistory: ATOMCODE_SESSION_HISTORY
}

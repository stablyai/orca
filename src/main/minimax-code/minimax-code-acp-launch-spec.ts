import { join } from 'node:path'
import type { AcpDialect } from '../acp/acp-dialects/acp-dialect'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { directoryAccountBinding } from '../acp/launch/acp-account-binding'
import { deliverAppendSystemPromptFileInstructions } from '../acp/launch/acp-instructions'
import { agentSessionSetupFor } from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import {
  resumeInvocationFromOptions,
  type StructuredAgentSessionHistory
} from '../native-chat/conversation-adoption/structured-agent-cli-conversations'

const MINIMAX_CODE_ACP_DIALECT: AcpDialect = {
  authenticationRequired: (error) =>
    error.code === 401 || /sign in to minimax|mcode login/i.test(error.message)
}

const MINIMAX_CODE_SESSION_HISTORY: StructuredAgentSessionHistory = {
  rowAgents: [],
  resumeAgents: ['minimax-code'],
  rowSessionId: (link) => link.handle.nativeId,
  parseResumeArgs: (args) =>
    resumeInvocationFromOptions(args, {
      targetless: ['-c', '--continue'],
      markers: ['--session']
    })
}

export const MINIMAX_CODE_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'minimax-code',
  command: 'mcode',
  args: () => ['acp'],
  env: {},
  dialect: MINIMAX_CODE_ACP_DIALECT,
  loginCommand: agentSessionSetupFor('minimax-code')?.loginCommand ?? ['mcode', 'login'],
  account: directoryAccountBinding('MINIMAX_HOME', (homePath) => join(homePath, '.minimax')),
  installDirectories: ({ homePath }) => [
    join(homePath, '.minimax-code', 'bin'),
    join(homePath, '.local', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin'
  ],
  modelDiscovery: {
    kind: 'session',
    listingNamesConfiguredModel: true
  },
  modelConfigFiles: ({ homePath }) => [join(homePath, '.minimax', 'config.yaml')],
  instructions: deliverAppendSystemPromptFileInstructions,
  compaction: true,
  transcriptImport: null,
  sessionHistory: MINIMAX_CODE_SESSION_HISTORY
}

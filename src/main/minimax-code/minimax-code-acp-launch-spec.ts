import { join } from 'node:path'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { GENERIC_ACP_DIALECT } from '../acp/acp-dialects/acp-dialect'
import { directoryAccountBinding } from '../acp/launch/acp-account-binding'
import { deliverAppendSystemPromptFileInstructions } from '../acp/launch/acp-instructions'
import { agentSessionSetupFor } from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import {
  resumeInvocationFromOptions,
  type StructuredAgentSessionHistory
} from '../native-chat/conversation-adoption/structured-agent-cli-conversations'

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
  dialect: GENERIC_ACP_DIALECT,
  loginCommand: agentSessionSetupFor('minimax-code')?.loginCommand ?? [],
  account: directoryAccountBinding('MINIMAX_DATA_DIR', (homePath) => join(homePath, '.minimax')),
  installDirectories: ({ homePath }) => [
    join(homePath, '.minimax-code', 'bin'),
    join(homePath, '.local', 'bin')
  ],
  // Its ACP session/new lists the account's models; only a session can list them.
  modelDiscovery: { kind: 'session', listingNamesConfiguredModel: false },
  instructions: deliverAppendSystemPromptFileInstructions,
  instructionsInWorkspace: true,
  transcriptImport: null,
  sessionHistory: MINIMAX_CODE_SESSION_HISTORY
}

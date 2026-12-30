import { GENERIC_ACP_DIALECT } from '../acp/acp-dialects/acp-dialect'
import { directoryAccountBinding } from '../acp/launch/acp-account-binding'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { agentSessionSetupFor } from '#shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import { resumeInvocationFromOptions } from '../native-chat/conversation-adoption/structured-agent-cli-conversations'
import { parseDoubaoModelListing } from './doubao-model-listing'

export const DOUBAO_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'doubao',
  command: 'doubao',
  args: () => ['acp', 'serve'],
  env: {},
  dialect: {
    ...GENERIC_ACP_DIALECT,
    modeChangeBusy: (error) => error.code === -32901,
    // Doubao reports a select by id without a category, separate from its interaction mode.
    permissionConfig: { category: '_permissions', defaultId: '_permissions' }
  },
  permissionModeConfig: {
    values: { ask: 'ask_always', auto: 'ask_risky', 'full-access': 'always_allow' },
    checkAutoOffered: true,
    reopenReportsEnforcedMode: true,
    // Even in always_allow, Doubao can forward tool approvals to the ACP client.
    fullAccessAnswersRequests: true
  },
  loginCommand: agentSessionSetupFor('doubao')?.loginCommand ?? [],
  account: directoryAccountBinding(
    process.platform === 'win32' ? 'USERPROFILE' : 'HOME',
    (homePath) => homePath
  ),
  installDirectories: () => [],
  // Doubao has no ACP session/delete, so listing via session/new would leave empty chats.
  modelDiscovery: {
    kind: 'command',
    args: ['model', 'list', '--output-format', 'json'],
    parse: parseDoubaoModelListing,
    listingNamesConfiguredModel: false
  },
  keepsEverySession: true,
  instructions: {
    eachStart: false,
    launch: async ({ text }) => ({ sessionMeta: { rules: text } })
  },
  transcriptImport: null,
  sessionHistory: {
    rowAgents: [],
    resumeAgents: ['doubao'],
    rowSessionId: (link) => link.handle.nativeId,
    parseResumeArgs: (args) =>
      resumeInvocationFromOptions(args, {
        targetless: ['-c', '--continue'],
        markers: ['--resume']
      })
  }
}

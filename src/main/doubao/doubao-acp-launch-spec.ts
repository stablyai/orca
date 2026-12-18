import { join } from 'node:path'
import {
  DOUBAO_MODEL_LIST_ARGS,
  parseDoubaoModelList
} from '../../shared/agent-session/options/model-catalog/doubao-model-list-probe'
import { agentSessionSetupFor } from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import { DOUBAO_ACP_DIALECT } from '../acp/acp-dialects/doubao-dialect'
import { directoryAccountBinding } from '../acp/launch/acp-account-binding'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import {
  resumeInvocationFromOptions,
  type StructuredAgentSessionHistory
} from '../native-chat/conversation-adoption/structured-agent-cli-conversations'

const DOUBAO_SESSION_HISTORY: StructuredAgentSessionHistory = {
  rowAgents: [],
  resumeAgents: ['doubao'],
  rowSessionId: (link) => link.handle.nativeId,
  parseResumeArgs: (args) =>
    resumeInvocationFromOptions(args, {
      targetless: ['-c', '--continue'],
      markers: ['--resume']
    })
}

export const DOUBAO_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'doubao',
  command: 'doubao',
  args: () => ['acp', 'serve'],
  env: { DOUBAO_CLI_NO_UPDATE_CHECK: '1' },
  dialect: DOUBAO_ACP_DIALECT,
  loginCommand: agentSessionSetupFor('doubao')?.loginCommand ?? [],
  account:
    process.platform === 'linux'
      ? directoryAccountBinding('XDG_DATA_HOME', (home) => join(home, '.local', 'share'))
      : directoryAccountBinding(
          process.platform === 'win32' ? 'USERPROFILE' : 'HOME',
          (home) => home
        ),
  installDirectories: () => [],
  minimumVersions: ['2.38.2'],
  // 2.40.0+ enforces Ask (`ask_always`), Auto (`ask_risky`), and Full access (`always_allow`)
  // through `_permissions`; older supported CLIs fall back to per-request approvals.
  permissionModeConfig: {
    minimumVersion: '2.40.0',
    values: {
      ask: 'ask_always',
      auto: 'ask_risky',
      'full-access': 'always_allow'
    },
    checkAutoOffered: true
  },
  modelDiscovery: {
    kind: 'command',
    args: DOUBAO_MODEL_LIST_ARGS,
    parse: (stdout) =>
      parseDoubaoModelList(stdout).map((model) => ({
        id: model.id,
        label: model.label,
        isDefault: model.isDefault === true,
        efforts: model.thinkingLevels?.map(({ id, label }) => ({ value: id, label })) ?? [],
        declaredDefaultEffort: model.defaultThinkingLevel ?? null
      })),
    listingNamesConfiguredModel: true
  },
  compaction: true,
  transcriptImport: null,
  sessionHistory: DOUBAO_SESSION_HISTORY,
  keepsEverySession: true
}

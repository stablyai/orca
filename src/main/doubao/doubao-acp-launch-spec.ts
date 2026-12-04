import { homedir } from 'node:os'
import { join } from 'node:path'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { DOUBAO_ACP_DIALECT } from '../acp/acp-dialects/doubao-dialect'
import { directoryAccountBinding, type AcpAccountBinding } from '../acp/launch/acp-account-binding'
import { deliverDoubaoInstructions } from '../acp/launch/acp-instructions'
import { agentSessionSetupFor } from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import {
  DOUBAO_MODEL_LIST_ARGS,
  parseDoubaoModelList
} from '../../shared/agent-session/options/model-catalog/doubao-model-list-probe'
import type { AgentSessionModelOption } from '../../shared/agent-session/options/model-catalog/agent-session-model-option'
import type { StructuredAgentSessionHistory } from '../native-chat/conversation-adoption/structured-agent-cli-conversations'

// Session History does not scan Doubao's store, so no history row or terminal resume maps to a chat.
const DOUBAO_SESSION_HISTORY: StructuredAgentSessionHistory = {
  rowAgents: [],
  rowSessionId: (link) => link.handle.nativeId,
  parseResumeArgs: () => null
}

function defaultDoubaoDataDir(
  homePath: string,
  env: Readonly<Record<string, string | undefined>> = process.env
): string {
  if (process.platform === 'win32') {
    const localAppData = env.LOCALAPPDATA?.trim() || join(homePath, 'AppData', 'Local')
    return join(localAppData, 'doubao_cli')
  }
  if (process.platform === 'darwin') {
    return join(homePath, 'Library', 'Application Support', 'doubao_cli')
  }
  const xdgDataHome = env.XDG_DATA_HOME?.trim() || join(homePath, '.local', 'share')
  return join(xdgDataHome, 'doubao_cli')
}

const doubaoHomeBinding = directoryAccountBinding('DOUBAO_HOME', (homePath, launchEnv) =>
  defaultDoubaoDataDir(homePath, launchEnv)
)

// Leave DOUBAO_HOME unset when running on the platform default directory so Doubao uses its native path.
export const DOUBAO_ACCOUNT: AcpAccountBinding = {
  ...doubaoHomeBinding,
  environment: (home, env) => {
    const pinned = doubaoHomeBinding.environment(home, env)
    const defaultFolder = defaultDoubaoDataDir(homedir(), env)
    return env.DOUBAO_HOME === undefined && pinned.DOUBAO_HOME === defaultFolder ? env : pinned
  }
}

function doubaoInstallDirectories(input: {
  env: Readonly<Record<string, string>>
  homePath: string
}): string[] {
  const { env, homePath } = input
  if (process.platform === 'win32') {
    const appData = env.APPDATA?.trim() || join(homePath, 'AppData', 'Roaming')
    return [join(appData, 'npm'), join(homePath, '.local', 'bin')]
  }
  return [join(homePath, '.local', 'bin'), '/usr/local/bin']
}

/** Parses `doubao model list --json` output into Orca ACP model catalog options. */
export function parseDoubaoAcpModels(stdout: string): AgentSessionModelOption[] {
  return parseDoubaoModelList(stdout).map((model) => {
    const efforts = (model.thinkingLevels ?? []).map((level) => ({
      value: level.id,
      label: level.label
    }))
    return {
      id: model.id,
      label: model.label,
      isDefault: model.isDefault === true,
      efforts,
      ...(model.defaultThinkingLevel
        ? {
            defaultEffort: model.defaultThinkingLevel,
            declaredDefaultEffort: model.defaultThinkingLevel
          }
        : {})
    }
  })
}

export const DOUBAO_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'doubao',
  command: 'doubao',
  args: () => ['acp', 'serve'],
  env: { DOUBAO_CLI_NO_UPDATE_CHECK: '1' },
  dialect: DOUBAO_ACP_DIALECT,
  loginCommand: agentSessionSetupFor('doubao')?.loginCommand ?? [],
  account: DOUBAO_ACCOUNT,
  installDirectories: doubaoInstallDirectories,
  minimumVersions: ['2.38.0'],
  // Non-Bash/Write/Edit tools still send `session/request_permission` even under `always_allow`,
  // so `fullAccessAnswersRequests` lets Orca auto-approve them under Full Access.
  permissionModeConfig: {
    values: {
      ask: 'ask_always',
      auto: 'ask_risky',
      'full-access': 'always_allow'
    },
    fullAccessAnswersRequests: true,
    reopenReportsEnforcedMode: true
  },
  modelDiscovery: {
    kind: 'command',
    args: DOUBAO_MODEL_LIST_ARGS,
    parse: parseDoubaoAcpModels,
    listingNamesConfiguredModel: true
  },
  instructions: deliverDoubaoInstructions,
  instructionsInWorkspace: true,
  compaction: true,
  transcriptImport: null,
  sessionHistory: DOUBAO_SESSION_HISTORY,
  // Doubao ACP supports session/load and session/list but has no session/delete.
  keepsEverySession: true
}

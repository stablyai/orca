import { homedir } from 'node:os'
import { join } from 'node:path'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { DOUBAO_ACP_DIALECT } from '../acp/acp-dialects/doubao-dialect'
import { directoryAccountBinding, type AcpAccountBinding } from '../acp/launch/acp-account-binding'
import { deliverDoubaoBotInstructions } from './doubao-bot-instructions'
import { agentSessionSetupFor } from '#shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import { deleteEnvKeys } from '#shared/runtime/install-sibling-require'
import {
  overlayEnvironmentVariables,
  readEnvironmentVariable
} from '#shared/shell/launch/environment-overlay'
import { isPlainRecord } from '#shared/validation/plain-record'
import type { AgentSessionModelOption } from '#shared/agent-session/options/model-catalog/agent-session-model-option'
import type { StructuredAgentSessionHistory } from '../native-chat/conversation-adoption/structured-agent-cli-conversations'

// Session History does not scan Doubao's store, so no history row or terminal resume maps to a chat.
const DOUBAO_SESSION_HISTORY: StructuredAgentSessionHistory = {
  rowAgents: [],
  rowSessionId: (link) => link.handle.nativeId,
  parseResumeArgs: () => null
}

const DOUBAO_HOME_ENV = 'DOUBAO_HOME'

function defaultDoubaoDataDir(
  homePath: string,
  env: Readonly<Record<string, string | undefined>>
): string {
  if (process.platform === 'win32') {
    const localAppData =
      readEnvironmentVariable(env, 'LOCALAPPDATA')?.trim() || join(homePath, 'AppData', 'Local')
    return join(localAppData, 'doubao_cli')
  }
  if (process.platform === 'darwin') {
    return join(homePath, 'Library', 'Application Support', 'doubao_cli')
  }
  const xdgDataHome =
    readEnvironmentVariable(env, 'XDG_DATA_HOME')?.trim() || join(homePath, '.local', 'share')
  return join(xdgDataHome, 'doubao_cli')
}

const doubaoHomeBinding = directoryAccountBinding(DOUBAO_HOME_ENV, defaultDoubaoDataDir)

// Leave DOUBAO_HOME unset when running on the platform default directory so Doubao uses its native path.
export const DOUBAO_ACCOUNT: AcpAccountBinding = {
  ...doubaoHomeBinding,
  environment: (home, env) => {
    const pinned = doubaoHomeBinding.environment(home, env)
    const defaultFolder = defaultDoubaoDataDir(homedir(), env)
    const resolvedHome = pinned[DOUBAO_HOME_ENV]
    if (resolvedHome === defaultFolder) {
      deleteEnvKeys(pinned, [DOUBAO_HOME_ENV])
      return pinned
    }
    return overlayEnvironmentVariables(env, { [DOUBAO_HOME_ENV]: resolvedHome }, process.platform)
  }
}

// When a chat pins Doubao's platform default home, `DOUBAO_ACCOUNT.environment` leaves `DOUBAO_HOME`
// unset so Doubao uses its native path; scrub inherited keys so an external `DOUBAO_HOME` cannot win.
export function scrubDoubaoAcpEnvironment(
  env: Record<string, string>,
  inherited: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform
): string[] {
  if (readEnvironmentVariable(env, DOUBAO_HOME_ENV, platform) !== undefined) {
    return []
  }
  const removed = new Set<string>([DOUBAO_HOME_ENV])
  const isDoubaoHomeKey = (key: string): boolean =>
    platform === 'win32' ? key.toUpperCase() === DOUBAO_HOME_ENV : key === DOUBAO_HOME_ENV
  for (const key of Object.keys(inherited)) {
    if (isDoubaoHomeKey(key)) {
      removed.add(key)
    }
  }
  return [...removed]
}

function doubaoInstallDirectories(input: {
  env: Readonly<Record<string, string>>
  homePath: string
}): string[] {
  const { env, homePath } = input
  if (process.platform === 'win32') {
    const appData =
      readEnvironmentVariable(env, 'APPDATA')?.trim() || join(homePath, 'AppData', 'Roaming')
    return [
      join(defaultDoubaoDataDir(homePath, env), 'app', 'current'),
      join(appData, 'npm'),
      join(homePath, '.local', 'bin')
    ]
  }
  return [join(homePath, '.local', 'bin'), '/usr/local/bin']
}

const EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']

export function parseDoubaoAcpModels(stdout: string): AgentSessionModelOption[] {
  let response: unknown
  try {
    response = JSON.parse(stdout)
  } catch {
    // A logged-out CLI can return plain text even with --json.
    return []
  }
  const result = isPlainRecord(response) && response.result
  if (!isPlainRecord(result) || result.type !== 'model_list' || !Array.isArray(result.models)) {
    return []
  }
  const models = new Map<string, AgentSessionModelOption>()
  for (const row of result.models) {
    if (!isPlainRecord(row) || typeof row.id !== 'string' || !row.id.trim() || models.has(row.id)) {
      continue
    }
    const offered = row.efforts
    const levels = EFFORTS.filter((level) => Array.isArray(offered) && offered.includes(level))
    const preferred = row.default_effort
    models.set(row.id, {
      id: row.id,
      label: typeof row.name === 'string' && row.name.trim() ? row.name : row.id,
      isDefault: row.is_default === true,
      efforts: levels.map((value) => ({ value, label: value })),
      ...(typeof preferred === 'string' && levels.includes(preferred)
        ? { defaultEffort: preferred, declaredDefaultEffort: preferred }
        : {})
    })
  }
  return [...models.values()]
}

export const DOUBAO_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'doubao',
  command: 'doubao',
  args: () => ['acp', 'serve'],
  env: { DOUBAO_CLI_NO_UPDATE_CHECK: '1' },
  scrubEnvironment: (env, inherited) => scrubDoubaoAcpEnvironment(env, inherited),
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
    args: ['model', 'list', '--json'],
    parse: parseDoubaoAcpModels,
    listingNamesConfiguredModel: true
  },
  instructions: { eachStart: true, withoutText: true, launch: deliverDoubaoBotInstructions },
  instructionsInWorkspace: true,
  compaction: true,
  transcriptImport: null,
  sessionHistory: DOUBAO_SESSION_HISTORY,
  // Doubao ACP supports session/load and session/list but has no session/delete.
  keepsEverySession: true
}

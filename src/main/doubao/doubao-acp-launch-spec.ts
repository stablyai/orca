import { join } from 'node:path'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { DOUBAO_ACP_DIALECT } from '../acp/acp-dialects/doubao-dialect'
import type { AcpAccountBinding } from '../acp/launch/acp-account-binding'
import { deliverDoubaoInstructions } from '../acp/launch/acp-instructions'
import { loadDoubaoSkillRoots } from '../acp/launch/acp-skill-roots'
import { isLegacyAgentSessionAccountHome } from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { resolveStructuredEnvAccountHomePath } from '../runtime/agent-session/environment/structured-agent-account-home'
import { agentSessionSetupFor } from '#shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import type { StructuredAgentSessionHistory } from '../native-chat/conversation-adoption/structured-agent-cli-conversations'
import type { AgentSessionOptionChoice } from '#shared/agent-session/agent-session-wire'
import type { AgentSessionModelOption } from '#shared/agent-session/options/model-catalog/agent-session-model-option'

// No Session History scanner yet, so Doubao has no rows to resume; its own `--resume` still reopens
// sessions from the terminal.
const DOUBAO_SESSION_HISTORY: StructuredAgentSessionHistory = {
  rowAgents: [],
  rowSessionId: (link) => link.handle.nativeId,
  parseResumeArgs: () => null
}

// `doubao model list --json`: `{ok, result: {models: [{id, name, is_default, efforts, default_effort}]}}`.
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function parseDoubaoModelListing(stdout: string): AgentSessionModelOption[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(stdout)
  } catch {
    return []
  }
  const result: unknown = isRecord(parsed) ? parsed.result : undefined
  const models: unknown = isRecord(result) ? result.models : undefined
  if (!Array.isArray(models)) {
    return []
  }
  const effortsOf = (value: unknown): AgentSessionOptionChoice[] =>
    Array.isArray(value)
      ? value.flatMap((effort) =>
          typeof effort === 'string' && effort !== '' ? [{ value: effort, label: effort }] : []
        )
      : []
  const options: AgentSessionModelOption[] = []
  for (const model of models) {
    if (!isRecord(model)) {
      continue
    }
    const { id, name, is_default, efforts, default_effort } = model
    if (typeof id !== 'string' || id === '') {
      continue
    }
    options.push({
      id,
      label: typeof name === 'string' && name !== '' ? name : id,
      isDefault: is_default === true,
      ...(typeof default_effort === 'string' && default_effort !== ''
        ? { defaultEffort: default_effort }
        : {}),
      efforts: effortsOf(efforts)
    })
  }
  return options
}

// Doubao keeps its login, config and sessions in one per-platform store no variable of its own
// relocates (`~/Library/Application Support/doubao_cli` on macOS), so a chat runs on whatever its
// launch environment selects (`LOCALAPPDATA`, `XDG_DATA_HOME`) or the OS default, and the pin only
// keeps a reopen from crossing stores.
function doubaoDataDirectory(homePath: string, env: NodeJS.ProcessEnv): string {
  if (process.platform === 'win32') {
    return join(env.LOCALAPPDATA?.trim() || join(homePath, 'AppData', 'Local'), 'doubao_cli')
  }
  if (process.platform === 'darwin') {
    return join(homePath, 'Library', 'Application Support', 'doubao_cli')
  }
  return join(env.XDG_DATA_HOME?.trim() || join(homePath, '.local', 'share'), 'doubao_cli')
}

const DOUBAO_ACCOUNT: AcpAccountBinding = {
  pin: { accountHomeVariable: 'DOUBAO_CLI_HOME' },
  resolve: async ({ launchEnv }) => ({
    variable: 'DOUBAO_CLI_HOME',
    path: resolveStructuredEnvAccountHomePath({
      launchEnv,
      variable: 'DOUBAO_CLI_HOME',
      defaultPath: (homePath) => doubaoDataDirectory(homePath, launchEnv)
    })
  }),
  environment: (home, env) => {
    if (!isLegacyAgentSessionAccountHome(home) || home.variable !== 'DOUBAO_CLI_HOME') {
      throw new Error('sessions of this agent pin DOUBAO_CLI_HOME')
    }
    return env
  }
}

export const DOUBAO_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'doubao',
  command: 'doubao',
  // `--skill-dir` is repeatable on the ACP server, so Orca's plugins and linked skills load through it.
  args: ({ pluginDirs }) => ['acp', 'serve', ...pluginDirs.flatMap((dir) => ['--skill-dir', dir])],
  env: {},
  dialect: DOUBAO_ACP_DIALECT,
  loginCommand: agentSessionSetupFor('doubao')?.loginCommand ?? [],
  account: DOUBAO_ACCOUNT,
  // The npm package puts `doubao` on PATH; the native installer's own folder is searched after it.
  installDirectories: ({ homePath }) => [join(homePath, '.local', 'bin')],
  // 2.38 added the ACP server (`doubao acp serve`).
  minimumVersions: ['2.38.0'],
  // Its modes: `default` always asks, `auto` only before risky commands, `bypass_permissions` never.
  permissionModeConfig: {
    values: { ask: 'default', auto: 'auto', 'full-access': 'bypass_permissions' }
  },
  modelDiscovery: {
    kind: 'command',
    args: ['model', 'list', '--json'],
    parse: parseDoubaoModelListing,
    listingNamesConfiguredModel: false
  },
  skillRoots: loadDoubaoSkillRoots,
  instructions: deliverDoubaoInstructions,
  instructionsInWorkspace: true,
  transcriptImport: null,
  sessionHistory: DOUBAO_SESSION_HISTORY,
  // No session/delete: a naming task's session would land in the user's Doubao history.
  keepsEverySession: true
}

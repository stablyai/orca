import { join } from 'node:path'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import type { AcpAccountBinding } from '../acp/launch/acp-account-binding'
import { DOUBAO_ACP_DIALECT } from '../acp/acp-dialects/doubao-dialect'
import { writeFolderContextFile } from '../acp/launch/acp-folder-context-file'
import type { AcpInstructionsDelivery } from '../acp/launch/acp-instructions'
import { AcpLaunchGate } from '../acp/launch/acp-launch-gate'
import type { AgentSessionModelOption } from '../../shared/agent-session/options/model-catalog/agent-session-model-option'
import { agentSessionSetupFor } from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import { isLegacyAgentSessionAccountHome } from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { resolveAbsoluteDirOverride } from '../../shared/file-access/absolute-dir-override'
import { readEnvironmentVariable } from '../../shared/shell/launch/environment-overlay'
import { resolveStructuredEnvAccountHomePath } from '../runtime/agent-session/environment/structured-agent-account-home'
import {
  resumeInvocationFromOptions,
  type StructuredAgentResumeInvocation,
  type StructuredAgentSessionHistory
} from '../native-chat/conversation-adoption/structured-agent-cli-conversations'

type DoubaoModelListing = {
  models?: {
    id?: string
    name?: string
    is_default?: boolean
    efforts?: string[]
    default_effort?: string
  }[]
}

// `doubao model list --json` logs progress lines first and ends with one result envelope:
// {"type":"result","subtype":"success","result":{"type":"model_list","models":[...]}}
function isModelListing(value: unknown): value is DoubaoModelListing {
  return typeof value === 'object' && value !== null
}

export function parseDoubaoModelListing(stdout: string): AgentSessionModelOption[] {
  const lines = stdout.split('\n').map((line) => line.trim())
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index]
    if (!line.startsWith('{') || !line.includes('"model_list"')) {
      continue
    }
    let listing: DoubaoModelListing
    try {
      const parsed: unknown = JSON.parse(line)
      const result =
        typeof parsed === 'object' && parsed !== null && 'result' in parsed ? parsed.result : null
      listing = isModelListing(result) ? result : {}
    } catch {
      continue
    }
    const models = listing.models ?? []
    return models.flatMap((model) => {
      if (!model.id || !model.name) {
        return []
      }
      return [
        {
          id: model.id,
          label: model.name,
          isDefault: model.is_default === true,
          defaultEffort: model.default_effort,
          efforts: (model.efforts ?? []).map((effort) => ({ value: effort, label: effort }))
        }
      ]
    })
  }
  return []
}

/** The data folder the Doubao CLI uses on this host, where its login and sessions live. */
export function doubaoDataDirectory(
  env: Readonly<Record<string, string | undefined>>,
  homePath: string
): string {
  if (process.platform === 'win32') {
    const localAppData = resolveAbsoluteDirOverride(
      readEnvironmentVariable(env, 'LOCALAPPDATA'),
      join(homePath, 'AppData', 'Local')
    )
    return join(localAppData, 'doubao_cli')
  }
  if (process.platform === 'darwin') {
    return join(homePath, 'Library', 'Application Support', 'doubao_cli')
  }
  const xdgDataHome = resolveAbsoluteDirOverride(
    readEnvironmentVariable(env, 'XDG_DATA_HOME'),
    join(homePath, '.local', 'share')
  )
  return join(xdgDataHome, 'doubao_cli')
}

// Doubao keeps one login per OS user in its app-data folder and honours no home override, so every
// chat shares that login: the binding names the folder Orca records and leaves the child's
// environment alone (setting HOME would move other tools, not Doubao's store).
const DOUBAO_ACCOUNT: AcpAccountBinding = {
  pin: { accountHomeVariable: 'DOUBAO_CLI_HOME' },
  resolve: async ({ launchEnv }) => ({
    variable: 'DOUBAO_CLI_HOME',
    path: resolveStructuredEnvAccountHomePath({
      launchEnv,
      variable: 'DOUBAO_CLI_HOME',
      defaultPath: (homePath, env) => doubaoDataDirectory(env, homePath)
    })
  }),
  environment: (home, env) => {
    if (!isLegacyAgentSessionAccountHome(home) || home.variable !== 'DOUBAO_CLI_HOME') {
      throw new Error('sessions of this agent pin DOUBAO_CLI_HOME')
    }
    return env
  }
}

// Every chat starts a process on the same OS-user login, so cold starts share a spawn window: the
// next one waits for the previous to open its session or exit, as the other shared-home agents do.
export const DOUBAO_LAUNCH_GATE = new AcpLaunchGate('Doubao Work')

// Doubao takes no system prompt over ACP, ignores `_meta`, and rereads the chat folder's AGENTS.md
// on every turn (live on 2.39.2: a codeword present at `session/new` but removed after it was gone
// on the first prompt, one written after the open was answered, and a value changed between two
// turns was picked up by the next). AGENTS.md is the only channel there is, so Orca writes its
// block there on each start, keeping the user's own text; chats sharing a folder with different
// standing instructions replace each other's block, as with the other agents that deliver this way.
export const deliverDoubaoInstructions: AcpInstructionsDelivery = {
  eachStart: true,
  launch: async ({ text, cwd }) => {
    await writeFolderContextFile(cwd, 'AGENTS.md', 'Doubao', text)
    return {}
  }
}

// `-c`/`--continue` resumes the latest session in the current folder only; a bare `--resume` opens
// the CLI's session picker, and `--resume <id>` takes the numeric id `doubao --list` shows.
function parseDoubaoResumeArgs(args: readonly string[]): StructuredAgentResumeInvocation | null {
  if (args.includes('-c') || args.includes('--continue')) {
    return { target: null, scope: 'cwd' }
  }
  const resumed = resumeInvocationFromOptions(args, { targetless: [], markers: ['--resume'] })
  if (!resumed) {
    return null
  }
  return resumed.target === null ? { target: null, opensPicker: true } : resumed
}

// Doubao keeps its transcripts in its own service and writes none to disk, so Session History does
// not scan doubao rows yet; native chats still resume over ACP `session/load`, and `resumeAgents`
// still guards terminal resumes.
const DOUBAO_SESSION_HISTORY: StructuredAgentSessionHistory = {
  rowAgents: [],
  resumeAgents: ['doubao'],
  rowSessionId: (link) => link.handle.nativeId,
  parseResumeArgs: parseDoubaoResumeArgs
}

// npm puts Doubao's global binary in the platform's npm prefix; PATH is still checked first.
function doubaoInstallDirectories({
  env,
  homePath
}: {
  env: Readonly<Record<string, string>>
  homePath: string
}): string[] {
  if (process.platform === 'win32') {
    const appData = resolveAbsoluteDirOverride(
      readEnvironmentVariable(env, 'APPDATA'),
      join(homePath, 'AppData', 'Roaming')
    )
    return [join(appData, 'npm')]
  }
  return [
    join(homePath, '.local', 'bin'),
    join(homePath, '.npm-global', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin'
  ]
}

export const DOUBAO_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'doubao',
  command: 'doubao',
  args: () => ['acp', 'serve'],
  // ACP runs without a TTY, where the update notifier is already quiet; say so explicitly so every
  // start skips the version check and waits on nothing.
  env: { DOUBAO_CLI_NO_UPDATE_CHECK: '1' },
  dialect: DOUBAO_ACP_DIALECT,
  loginCommand: agentSessionSetupFor('doubao')?.loginCommand ?? [],
  account: DOUBAO_ACCOUNT,
  launchGate: DOUBAO_LAUNCH_GATE,
  // 2.39.2 is the release checked live with these ACP modes, model/effort config options and
  // `session/load`; older builds may lack parts of that surface.
  minimumVersions: ['2.39.2'],
  installDirectories: doubaoInstallDirectories,
  // Doubao's ACP accepts only stdio MCP servers and rejects relative commands (live on 2.39.2).
  absoluteMcpCommands: true,
  modelDiscovery: {
    kind: 'command',
    args: ['model', 'list', '--json'],
    parse: parseDoubaoModelListing,
    listingNamesConfiguredModel: false
  },
  // Doubao enforces its own permission modes through the `_permissions` config option:
  // `ask_always` asks for every tool, `ask_risky` adds risk checking, `always_allow` asks nothing.
  permissionModeConfig: {
    values: {
      ask: 'ask_always',
      auto: 'ask_risky',
      'full-access': 'always_allow'
    },
    reopenReportsEnforcedMode: true,
    checkAutoOffered: true
  },
  compaction: true,
  // Its ACP declares no system-prompt channel; Doubao reads the folder's AGENTS.md itself, on every
  // turn, so the delivery writes that file in whatever folder the chat runs.
  instructions: deliverDoubaoInstructions,
  // The text reaches it through the folder's file, so Orca does not add the visuals section.
  instructionsInWorkspace: true,
  // Its ACP server keeps sessions in Doubao's own store; Orca's Session History does not read it.
  transcriptImport: null,
  // It cannot delete sessions (`session/delete` is not implemented): keep every session it makes
  // rather than running cleanup or naming turns that would leave stray sessions behind.
  keepsEverySession: true,
  sessionHistory: DOUBAO_SESSION_HISTORY
}

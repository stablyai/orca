import { join } from 'node:path'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { CURSOR_ACP_DIALECT } from '../acp/acp-dialects/cursor-dialect'
import { readCursorModelCatalog } from '../acp/acp-dialects/cursor-model-catalog'
import { directoryAccountBinding } from '../acp/launch/acp-account-binding'
import { cursorMinimumVersion } from '../acp/launch/acp-minimum-versions'
import { deliverCursorInstructions } from '../acp/launch/acp-instructions'
import { agentSessionSetupFor } from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import { deleteEnvKeys } from '../../shared/runtime/install-sibling-require'
import { readEnvironmentVariable } from '../../shared/shell/launch/environment-overlay'
import type { StructuredAgentSessionHistory } from '../native-chat/conversation-adoption/structured-agent-cli-conversations'

// `--resume <id>` reads the terminal store; it cannot open a chat's ACP session.
const CURSOR_SESSION_HISTORY: StructuredAgentSessionHistory = {
  rowAgents: ['cursor'],
  rowSessionId: (link) => link.handle.nativeId,
  parseResumeArgs: () => null
}

// Mitigates a Cursor CLI bug (#50797): in Git Bash its hooks run in bash but keep their PowerShell prelude.
function scrubGitBashEnvironment(
  env: Record<string, string>,
  inherited: NodeJS.ProcessEnv,
  _antigravityChatAuth?: unknown,
  launchEnv: Readonly<Record<string, string>> = {}
): string[] {
  if (process.platform !== 'win32') {
    return []
  }
  const shell = (
    readEnvironmentVariable(env, 'SHELL') ??
    readEnvironmentVariable(inherited, 'SHELL') ??
    ''
  ).toLowerCase()
  // Cursor's own test is /git.*bash\.exe$/i; any other SHELL stays.
  const isGitBash = shell.includes('git') && shell.endsWith('bash.exe')
  const keys = ['MSYSTEM', 'EXEPATH', ...(isGitBash ? ['SHELL'] : [])].filter(
    (key) => readEnvironmentVariable(launchEnv, key) === undefined
  )
  deleteEnvKeys(env, keys)
  return keys
}

// The config folder holds Cursor's allowlist and sessions; its login lives elsewhere per platform.
function cursorConfigDirectory(homePath: string, env: NodeJS.ProcessEnv): string {
  const xdg = env.XDG_CONFIG_HOME?.trim()
  return xdg ? join(xdg, 'cursor') : join(homePath, '.cursor')
}

export const CURSOR_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'cursor',
  command: 'cursor-agent',
  // No bypass flag; full access approves permission requests individually.
  args: () => ['--disable-auto-update', 'acp'],
  env: {},
  scrubEnvironment: scrubGitBashEnvironment,
  dialect: CURSOR_ACP_DIALECT,
  loginCommand: agentSessionSetupFor('cursor')?.loginCommand ?? [],
  // No authMethod: `authenticate` while signed out opens a browser and waits.
  account: directoryAccountBinding('CURSOR_CONFIG_DIR', cursorConfigDirectory),
  // The install script's default prefix.
  installDirectories: ({ homePath }) => [join(homePath, '.local', 'bin')],
  minimumVersions: cursorMinimumVersion,
  modelDiscovery: {
    kind: 'initialize',
    read: (_initialized, connection) => readCursorModelCatalog(connection),
    // Each model's listed defaults are its own, not the model a new session starts on.
    listingNamesConfiguredModel: false
  },
  // The opening rule is removed right after session open rather than left in the workspace.
  instructions: deliverCursorInstructions,
  transcriptImport: null,
  sessionHistory: CURSOR_SESSION_HISTORY,
  // No session/close or delete: a naming task's session would stay in the user's Cursor history.
  keepsEverySession: true
}

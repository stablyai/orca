// Import first in test and build entry points: a shell inside Orca names the running app's profile, hook server and pane.
// Values a test or smoke sets for its own child are added later, so they survive. ORCA_BACKGROUND_LAUNCH must stay.
const LIVE_ORCA_PREFIXES = [
  'ORCA_AGENT_HOOK_',
  'ORCA_AGENT_LAUNCH',
  'ORCA_AGENT_SESSION_',
  'ORCA_AGENT_TEAMS_',
  'ORCA_RUNTIME_SOURCE_'
]
const LIVE_ORCA_VARIABLES = new Set([
  'ORCA_USER_DATA',
  'ORCA_USER_DATA_PATH',
  'ORCA_DEV_USER_DATA_PATH',
  'ORCA_APP_RESOURCES_PATH',
  'ORCA_CLI_COMMAND',
  'ORCA_CLI_BIN_DIR',
  'ORCA_ENVIRONMENT',
  'ORCA_PAIRING_CODE',
  'ORCA_REMOTE_PAIRING',
  'ORCA_BOT_TOOLS_TOKEN',
  'ORCA_MCP_TOKEN',
  'ORCA_STRUCTURED_SESSION',
  'ORCA_TERMINAL_HANDLE',
  'ORCA_AGENT_PANE',
  'ORCA_PANE_KEY',
  'ORCA_TAB_ID',
  'ORCA_WORKTREE_ID',
  'ORCA_WORKSPACE_ID',
  'ORCA_SHELL_READY_ROOT',
  'ORCA_ATTRIBUTION_SHIM_DIR',
  'ORCA_HISTFILE',
  'ORCA_CODEX_HOME',
  'ORCA_CLAUDE_CONFIG_DIR',
  'ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR',
  'ORCA_CLAUDE_HOOK_PLUGIN_DIR',
  'ORCA_CLAUDE_PROFILE_POINTER',
  'ORCA_OPENCODE_CONFIG_DIR',
  'ORCA_MIMOCODE_CONFIG_DIR'
])
// Orca aims these at its own folder, but users set them too; drop only the ones inside it.
const SHARED_VARIABLES = [
  'CODEX_HOME',
  'OPENCODE_CONFIG_DIR',
  'MIMOCODE_CONFIG_DIR',
  'PI_CODING_AGENT_DIR',
  'CLAUDE_CODE_PLUGIN_DIRS',
  'HISTFILE'
]

const liveFolders = [process.env.ORCA_USER_DATA, process.env.ORCA_USER_DATA_PATH].filter(Boolean)
for (const name of SHARED_VARIABLES) {
  if (liveFolders.some((folder) => process.env[name]?.includes(folder))) {
    delete process.env[name]
  }
}
for (const name of Object.keys(process.env)) {
  const key = name.toUpperCase()
  if (LIVE_ORCA_VARIABLES.has(key) || LIVE_ORCA_PREFIXES.some((prefix) => key.startsWith(prefix))) {
    delete process.env[name]
  }
}

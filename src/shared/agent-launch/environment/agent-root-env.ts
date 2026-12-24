/** Variables that relocate agent homes; Session History's scanner receives them. */
export const AGENT_ROOT_ENV_ALLOWLIST = [
  // Managed Windows profiles can relocate Devin’s data through APPDATA.
  'APPDATA',
  'CLAUDE_CONFIG_DIR',
  'CODEBUDDY_CONFIG_DIR',
  'CODEX_HOME',
  'CLINE_DATA_DIR',
  'CLINE_DIR',
  'CLINE_SESSION_DATA_DIR',
  'COPILOT_HOME',
  'DEVIN_HOME',
  'DSH_HOME',
  'FACTORY_HOME_OVERRIDE',
  'GROK_HOME',
  'HERMES_HOME',
  'JCODE_HOME',
  'KIMI_CODE_HOME',
  'KIRO_HOME',
  // Hermes' Windows installs live in %LOCALAPPDATA%\hermes.
  'LOCALAPPDATA',
  'OMP_CODING_AGENT_DIR',
  'OMP_PROFILE',
  'OPENCLAW_STATE_DIR',
  'OPENCODE_DB',
  'PI_CODING_AGENT_DIR',
  'PI_CONFIG_DIR',
  'PI_PROFILE',
  'PRIME_AGENT_CODING_AGENT_DIR',
  'PRIME_AGENT_CODING_AGENT_SESSION_DIR',
  'PRIME_AGENT_SESSION_DIR',
  'QODER_CLI_HOME',
  'QODER_CONFIG_DIR',
  // OpenCode and migrated OMP stores follow the XDG data root.
  'XDG_DATA_HOME'
] as const

/** Every variable that can move the folder an agent keeps its sessions in, for a launch that must not move it. */
export const AGENT_SESSION_FOLDER_ENV: readonly string[] = [
  ...AGENT_ROOT_ENV_ALLOWLIST,
  'ANTIGRAVITY_APP_DATA_DIR',
  'AUGMENT_CACHE_DIR',
  'CURSOR_CONFIG_DIR',
  'GEMINI_CLI_HOME',
  'GEMINI_HOME',
  'GOOSE_PATH_ROOT',
  'HOME',
  'MIMOCODE_HOME',
  'OPENCLAUDE_CONFIG_DIR',
  'QODERCN_CLI_HOME',
  'QODERCN_CONFIG_DIR',
  'QWEN_CLI_HOME',
  'QWEN_CONFIG_DIR',
  'QWEN_HOME',
  'USERPROFILE',
  'VIBE_HOME',
  // Cursor's folder falls back to the XDG config root.
  'XDG_CONFIG_HOME',
  // OpenCode's data and state roots move together.
  'XDG_STATE_HOME'
]

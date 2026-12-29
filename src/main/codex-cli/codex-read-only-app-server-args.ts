export const CODEX_DISABLE_PLUGINS_ARGS = ['-c', 'features.plugins=false'] as const

// Managed homes own auth.json; force file store so OS keyrings never shadow or delete it (#59150).
export const CODEX_FILE_AUTH_STORE_ARGS = ['-c', 'cli_auth_credentials_store=file'] as const

// Replaces legacy config.toml values; on-request because requirements reject never when a configured danger-full-access is disallowed.
// No root -s/-a: app-server ignores them, and Codex rejects them beside the Command's own --yolo, -a or -s.
// Disable plugins only for short-lived probes; marketplace clones can outlive probe teardown.
export const CODEX_SHORT_LIVED_PROBE_APP_SERVER_ARGS = [
  '-c',
  'approval_policy=on-request',
  ...CODEX_DISABLE_PLUGINS_ARGS,
  'app-server'
] as const

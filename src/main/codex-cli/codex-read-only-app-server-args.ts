export const CODEX_DISABLE_PLUGINS_ARGS = ['-c', 'features.plugins=false'] as const

// Replaces legacy config.toml values; on-request because requirements reject never when a configured danger-full-access is disallowed.
const APPROVAL_POLICY_OVERRIDE_ARGS = ['-c', 'approval_policy=on-request'] as const

// No root -s/-a: app-server ignores them, and Codex rejects them beside the Command's own --yolo, -a or -s.
export const CODEX_READ_ONLY_APP_SERVER_ARGS = [
  ...APPROVAL_POLICY_OVERRIDE_ARGS,
  'app-server'
] as const

// Disable plugins only for short-lived probes; marketplace clones can outlive probe teardown.
export const CODEX_SHORT_LIVED_PROBE_APP_SERVER_ARGS = [
  ...APPROVAL_POLICY_OVERRIDE_ARGS,
  ...CODEX_DISABLE_PLUGINS_ARGS,
  'app-server'
] as const

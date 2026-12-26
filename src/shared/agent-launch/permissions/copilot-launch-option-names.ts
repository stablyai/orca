export const COPILOT_CONTEXT_TIERS = ['default', 'long_context'] as const
export type CopilotContext = (typeof COPILOT_CONTEXT_TIERS)[number]

// Copilot CLI permission-granting flags so Orca never stacks `--yolo` onto user-specified allow rules.
// Deny rules (`--deny-tool`, `--deny-url`) win over `--yolo`/`--allow-all`, so deny-only args keep Full access.
export const COPILOT_PERMISSION_CARRIERS = [
  '--allow-all',
  '--allow-all-tools',
  '--allow-all-paths',
  '--allow-all-urls',
  '--allow-tool',
  '--allow-url',
  '--assisted-approval',
  '--yolo'
] as const

// Zero-operand Copilot CLI switches forwarded by Orca; optional-value flags stay uncertain.
export const COPILOT_LAUNCH_SWITCHES = [
  '--disable-builtin-mcps',
  '--disable-client-telemetry',
  '--disallow-temp-dir',
  '--enable-all-github-mcp-tools',
  '--experimental',
  '--no-ask-user',
  '--no-auto-update',
  '--no-experimental',
  '--sandbox'
] as const

export const COPILOT_VARIADIC = [
  '--allow-tool',
  '--allow-url',
  '--available-tools',
  '--deny-tool',
  '--deny-url',
  '--excluded-tools',
  '--secret-env-vars'
] as const

export const COPILOT_LAUNCH_VALUE_OPTIONS = [
  '--add-dir',
  '--add-github-mcp-tool',
  '--add-github-mcp-toolset',
  '--additional-mcp-config',
  '--agent',
  '--allow-tool',
  '--allow-url',
  '--auto-tier',
  '--available-tools',
  '--context',
  '--deny-tool',
  '--deny-url',
  '--disable-mcp-server',
  '--enable-mcp-server',
  '--excluded-tools',
  '--log-dir',
  '--log-level',
  '--max-ai-credits',
  '--max-autopilot-continues',
  '--mode',
  '--model',
  '--plugin-dir',
  '--reasoning-effort',
  '--secret-env-vars'
] as const

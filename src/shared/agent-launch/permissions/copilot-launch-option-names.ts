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

export const COPILOT_VARIADIC = [
  '--allow-tool',
  '--deny-tool',
  '--allow-url',
  '--deny-url'
] as const

export const COPILOT_LAUNCH_VALUE_OPTIONS = [
  '--model',
  '--reasoning-effort',
  '--context',
  '--agent',
  '--add-dir',
  '--allow-tool',
  '--deny-tool',
  '--allow-url',
  '--deny-url',
  '--mode'
] as const

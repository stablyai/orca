// Pi CLI (parseArgs) zero-operand switches from its 1.12.0 help.
export const PI_LAUNCH_SWITCHES = [
  '--approve',
  '-a',
  '--continue',
  '-c',
  '--help',
  '-h',
  '--no-approve',
  '-na',
  '--no-builtin-tools',
  '-nbt',
  '--no-context-files',
  '-nc',
  '--no-extensions',
  '-ne',
  '--no-mcp',
  '--no-prompt-templates',
  '-np',
  '--no-session',
  '--no-skills',
  '-ns',
  '--no-themes',
  '--no-tools',
  '-nt',
  '--offline',
  '--print',
  '-p',
  '--resume',
  '-r',
  '--verbose',
  '--version',
  '-v'
]

// --mode, --use-theme and --tui-mode refuse dash-leading values; --list-models takes a non-flag search.
export const PI_LAUNCH_VALUE_OPTIONS = ['--list-models', '--mode', '--tui-mode', '--use-theme']

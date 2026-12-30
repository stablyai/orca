// Codex CLI (clap) zero-operand switches and value options from its 0.180 help.
export const CODEX_LAUNCH_SWITCHES = [
  '--approve-for-me',
  '--cloud',
  '--dangerously-bypass-approvals-and-sandbox',
  '--dangerously-bypass-hook-trust',
  '-h',
  '--help',
  '--no-alt-screen',
  '--no-daemon',
  '--oss',
  '--search',
  '--strict-config',
  '-V',
  '--version',
  '--worktree'
]

export const CODEX_LAUNCH_VALUE_OPTIONS = [
  '-a',
  '--add-dir',
  '--ask-for-approval',
  '-c',
  '--cd',
  '-C',
  '--config',
  '--disable',
  '--enable',
  '--env',
  '-i',
  '--image',
  '--local-provider',
  '-m',
  '--model',
  '-p',
  '--profile',
  '--remote',
  '--remote-auth-token-env',
  '-s',
  '--sandbox'
]

// `-i, --image <FILE>...` takes one or more files.
export const CODEX_VARIADIC = ['-i', '--image']

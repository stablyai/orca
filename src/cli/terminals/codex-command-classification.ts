import {
  commandBasename,
  stripShellLaunchPrefix,
  tokenizeLeadingShellWords
} from './shell-launch-prefix'

const CODEX_NON_INTERACTIVE_SUBCOMMANDS = new Set([
  'exec',
  'e',
  'review',
  'logout',
  'mcp',
  'plugin',
  'mcp-server',
  'app-server',
  'remote-control',
  'app',
  'completion',
  'update',
  'doctor',
  'sandbox',
  'debug',
  'execpolicy',
  'apply',
  'a',
  'cloud',
  'cloud-tasks',
  'responses-api-proxy',
  'stdio-to-uds',
  'exec-server',
  'features',
  'help',
  'version'
])
const CODEX_NON_INTERACTIVE_CLOUD_SUBCOMMANDS = new Set([
  'exec',
  'status',
  'list',
  'apply',
  'diff',
  'help'
])
const CODEX_NON_INTERACTIVE_LOGIN_SUBCOMMANDS = new Set(['status', 'help'])
const CODEX_GLOBAL_FLAGS_WITH_VALUES = new Set([
  '--config',
  '-c',
  '--enable',
  '--disable',
  '--remote',
  '--remote-auth-token-env',
  '--image',
  '-i',
  '--model',
  '-m',
  '--local-provider',
  '--profile',
  '-p',
  '--sandbox',
  '-s',
  '--cd',
  '-C',
  '--add-dir',
  '--ask-for-approval',
  '-a',
  '--env'
])
const CODEX_GLOBAL_BOOLEAN_FLAGS = new Set([
  '--oss',
  '--dangerously-bypass-approvals-and-sandbox',
  '--full-auto', // Removed upstream; kept for older Codex installs.
  '--yolo',
  '--approve-for-me',
  '--not-so-yolo',
  '--dangerously-bypass-hook-trust',
  '--worktree',
  '--strict-config',
  '--cloud',
  '--search',
  '--no-alt-screen',
  '--no-daemon',
  '--help',
  '-h',
  '--version',
  '-V'
])
const CODEX_LOGIN_FLAGS_WITH_VALUES = new Set(['-c', '--config', '--enable', '--disable'])
const CODEX_LOGIN_BOOLEAN_FLAGS = new Set([
  '--with-api-key',
  '--with-access-token',
  '--device-auth',
  '--help',
  '-h'
])
const CODEX_CLOUD_FLAGS_WITH_VALUES = new Set(['-c', '--config', '--enable', '--disable'])
const CODEX_CLOUD_BOOLEAN_FLAGS = new Set(['--help', '-h', '--version', '-V'])

type CodexCommandToken = {
  value: string
  index: number
}

function isCodexExecutable(command: string): boolean {
  return command === 'codex' || command === 'codex.exe' || command === 'codex.cmd'
}

function isClaudeExecutable(command: string): boolean {
  return command === 'claude' || command === 'claude.exe' || command === 'claude.cmd'
}

const CLAUDE_FLAGS_WITH_VALUES = new Set([
  '--model',
  '--fallback-model',
  '--system-prompt',
  '--append-system-prompt',
  '--mcp-config',
  '--add-dir',
  '--allowedTools',
  '--allowed-tools',
  '--disallowedTools',
  '--disallowed-tools',
  '--tools',
  '--name',
  '-n',
  '--session-id',
  '--permission-mode',
  '--output-format',
  '--input-format',
  '--max-turns',
  '--agent',
  '--settings',
  '--setting-sources'
])

function codexGlobalOptionName(token: string): string {
  const separatorIndex = token.indexOf('=')
  return separatorIndex === -1 ? token : token.slice(0, separatorIndex)
}

function isHelpFlag(token: string): boolean {
  return token === '--help' || token === '-h'
}

function isVersionFlag(token: string): boolean {
  return token === '--version' || token === '-V'
}

function isClaudePrintFlag(token: string): boolean {
  const optionName = codexGlobalOptionName(token)
  return optionName === '-p' || optionName === '--print'
}

function findCodexSubcommand(
  tokens: string[],
  startIndex: number,
  flagsWithValues: Set<string>,
  booleanFlags: Set<string>
): CodexCommandToken | null {
  for (let i = startIndex; i < tokens.length; i += 1) {
    const token = tokens[i]
    if (token === '--') {
      return tokens[i + 1] ? { value: '<prompt>', index: i + 1 } : null
    }

    const optionName = codexGlobalOptionName(token)
    if (isHelpFlag(optionName) || isVersionFlag(optionName)) {
      return { value: isVersionFlag(optionName) ? 'version' : 'help', index: i }
    }
    if (flagsWithValues.has(optionName)) {
      if (optionName === token) {
        i += 1
      }
      continue
    }
    if (booleanFlags.has(optionName)) {
      continue
    }
    return { value: token, index: i }
  }
  return null
}

function isNonInteractiveCodexSubcommand(tokens: string[]): boolean {
  const subcommand = findCodexSubcommand(
    tokens,
    1,
    CODEX_GLOBAL_FLAGS_WITH_VALUES,
    CODEX_GLOBAL_BOOLEAN_FLAGS
  )
  if (!subcommand) {
    return false
  }

  const normalizedSubcommand = subcommand.value.toLowerCase()
  if (normalizedSubcommand === 'login') {
    // Bare codex login opens an auth flow; only status/help or stdin-token modes are background-safe.
    const loginStartIndex = subcommand.index + 1
    const loginSubcommand = findCodexSubcommand(
      tokens,
      loginStartIndex,
      CODEX_LOGIN_FLAGS_WITH_VALUES,
      CODEX_LOGIN_BOOLEAN_FLAGS
    )
    return (
      tokens
        .slice(loginStartIndex)
        .some((token) => token === '--with-api-key' || token === '--with-access-token') ||
      tokens.slice(loginStartIndex).some(isHelpFlag) ||
      (loginSubcommand !== null &&
        CODEX_NON_INTERACTIVE_LOGIN_SUBCOMMANDS.has(loginSubcommand.value.toLowerCase()))
    )
  }
  if (normalizedSubcommand === 'cloud') {
    // Bare codex cloud is interactive; named subcommands are one-shot commands.
    const cloudStartIndex = subcommand.index + 1
    const cloudSubcommand = findCodexSubcommand(
      tokens,
      cloudStartIndex,
      CODEX_CLOUD_FLAGS_WITH_VALUES,
      CODEX_CLOUD_BOOLEAN_FLAGS
    )
    return (
      tokens.slice(cloudStartIndex).some((token) => isHelpFlag(token) || isVersionFlag(token)) ||
      (cloudSubcommand !== null &&
        CODEX_NON_INTERACTIVE_CLOUD_SUBCOMMANDS.has(cloudSubcommand.value.toLowerCase()))
    )
  }

  return CODEX_NON_INTERACTIVE_SUBCOMMANDS.has(normalizedSubcommand)
}

function isNonInteractiveClaudeInvocation(tokens: string[]): boolean {
  for (let i = 1; i < tokens.length; i += 1) {
    const token = tokens[i]
    if (token === '--') {
      break
    }
    if (isHelpFlag(token) || isVersionFlag(token) || isClaudePrintFlag(token)) {
      return true
    }
    if (token === '--resume' || token === '-r') {
      if (tokens[i + 1] !== undefined && !tokens[i + 1].startsWith('-')) {
        i += 1
      }
    } else if (CLAUDE_FLAGS_WITH_VALUES.has(token)) {
      i += 1
    }
  }
  return false
}

export function shouldUseRendererBackedInteractiveTerminal(command: string | undefined): boolean {
  if (!command) {
    return false
  }

  const tokens = stripShellLaunchPrefix(tokenizeLeadingShellWords(command.trim(), 32))

  const executable = tokens[0] ? commandBasename(tokens[0]) : ''
  if (isCodexExecutable(executable)) {
    return !isNonInteractiveCodexSubcommand(tokens)
  }
  if (isClaudeExecutable(executable)) {
    return !isNonInteractiveClaudeInvocation(tokens)
  }
  return false
}

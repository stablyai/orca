import { tokenizeCommandLine } from '#shared/agent-status/process/agent-command-line-entrypoint'
import { isShellProcess } from '#shared/agent-status/process/shell-process-detection'
import { unreadableArgvName } from '#shared/process-observation/tables/process-table-snapshot'
import { getCommandTokenPathBasename } from '#shared/shell/command-resolution/command-token-scanner'

const WINDOWS_EXTENSION_RE = /\.(?:exe|cmd|bat|ps1)$/i
const POSIX_SHORT_FLAGS = /^[ilfd]+$/
const POSIX_VALUE_SHORT_FLAGS = /^[+-][oO]$/
const POSIX_LONG_FLAGS = new Set([
  '--login',
  '--interactive',
  '--noprofile',
  '--norc',
  '--noediting',
  '--posix',
  '--restricted',
  '--no-rcs',
  '--no-global-rcs',
  '--rcs'
])
const POSIX_VALUE_LONG_FLAGS = new Set(['--rcfile', '--init-file'])
const FISH_SHORT_FLAGS = /^[ilPN]+$/
const FISH_LONG_FLAGS = new Set(['--login', '--interactive', '--private', '--no-config'])
const POWERSHELL_FLAGS = new Set([
  '-l',
  '--login',
  '-login',
  '-i',
  '--interactive',
  '-interactive',
  '-nol',
  '-nologo',
  '--nologo',
  '-nop',
  '-noprofile',
  '--noprofile'
])
const NUSHELL_FLAGS = new Set([
  '-l',
  '--login',
  '-i',
  '--interactive',
  '--no-config-file',
  '--no-history',
  '--no-std-lib'
])
const BASIC_INTERACTIVE_FLAGS = new Set(['-l', '--login', '-i', '--interactive'])

function normalizedShellExe(token: string): string {
  return getCommandTokenPathBasename(token)
    .replace(/^-/, '')
    .toLowerCase()
    .replace(WINDOWS_EXTENSION_RE, '')
}

function arePosixInteractiveArgs(args: readonly string[]): boolean {
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index]
    if (POSIX_LONG_FLAGS.has(token)) {
      continue
    }
    const eqIndex = token.indexOf('=')
    if (eqIndex > 0 && POSIX_VALUE_LONG_FLAGS.has(token.slice(0, eqIndex))) {
      if (eqIndex === token.length - 1) {
        return false
      }
      continue
    }
    if (POSIX_VALUE_LONG_FLAGS.has(token) || POSIX_VALUE_SHORT_FLAGS.test(token)) {
      if (index + 1 >= args.length || !args[index + 1]) {
        return false
      }
      index += 1
      continue
    }
    if (
      token.length >= 2 &&
      (token[0] === '-' || token[0] === '+') &&
      !token.startsWith('--') &&
      POSIX_SHORT_FLAGS.test(token.slice(1))
    ) {
      continue
    }
    return false
  }
  return true
}

function areInteractiveShellArgs(exe: string, args: readonly string[]): boolean {
  if (args.length === 0) {
    return true
  }
  if (exe === 'cmd') {
    return false
  }
  if (exe === 'fish') {
    return args.every(
      (token) =>
        FISH_LONG_FLAGS.has(token) ||
        (token.startsWith('-') && !token.startsWith('--') && FISH_SHORT_FLAGS.test(token.slice(1)))
    )
  }
  if (exe === 'pwsh' || exe === 'powershell') {
    return args.every((token) => POWERSHELL_FLAGS.has(token.toLowerCase()))
  }
  if (exe === 'nu') {
    return args.every((token) => NUSHELL_FLAGS.has(token))
  }
  if (exe === 'elvish' || exe === 'xonsh') {
    return args.every((token) => BASIC_INTERACTIVE_FLAGS.has(token))
  }
  return arePosixInteractiveArgs(args)
}

/** True only when readable argv proves an interactive shell with no script, `-c`, or command flags. */
export function isInteractiveShellCommand(command: string): boolean {
  if (!command || unreadableArgvName(command) !== null) {
    return false
  }
  const tokens = tokenizeCommandLine(command)
  if (tokens.length === 0) {
    return false
  }
  const exe = normalizedShellExe(tokens[0])
  if (!exe || !isShellProcess(exe)) {
    return false
  }
  return areInteractiveShellArgs(exe, tokens.slice(1))
}

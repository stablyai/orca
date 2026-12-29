// Fail-closed deterministic fast-path for low-risk read-only developer commands before LLM review.
import { basename } from 'node:path'
import type { RequestPermissionRequest } from '../generated/acp-protocol.generated'
import { isDegradedAcpPermissionRequest } from '../protocol/acp-permission-requests'
import * as workerApproval from './acp-antigravity-worker-orchestration-approval'
import { hasSecurityWarningMetadata, isRecord } from './acp-external-permission-reviewer-protocol'
import { tokenizeSimpleCommand } from './acp-simple-command-tokenizer'

const GIT_READ_ONLY_SUBCOMMANDS: ReadonlySet<string> = new Set([
  'status',
  'diff',
  'log',
  'show',
  'rev-parse',
  'ls-files',
  'ls-remote',
  'merge-base',
  'cat-file',
  'fetch',
  'describe',
  'shortlog',
  'rev-list',
  'name-rev',
  'check-ignore',
  'for-each-ref',
  'show-ref'
])

const GIT_FORBIDDEN_FLAGS: ReadonlySet<string> = new Set([
  '-c',
  '--config-env',
  '--exec-path',
  '--git-dir',
  '--work-tree',
  '--upload-pack',
  '--receive-pack',
  '--ext-diff',
  '--textconv',
  '--output',
  '-o',
  '--write-out'
])

const GH_READ_ONLY_ACTIONS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['pr', new Set(['view', 'list', 'checks', 'diff', 'status'])],
  ['issue', new Set(['view', 'list', 'status'])],
  ['run', new Set(['view', 'list'])],
  ['release', new Set(['view', 'list'])],
  ['workflow', new Set(['view', 'list'])],
  ['repo', new Set(['view', 'list'])]
])

const GH_FORBIDDEN_FLAGS: ReadonlySet<string> = new Set([
  '--web',
  '-w',
  '--clobber',
  '--output',
  '-O',
  '--dir',
  '-D',
  '--pattern',
  '--archive'
])

const VERSION_ONLY_BINARIES: ReadonlySet<string> = new Set([
  'node',
  'npm',
  'pnpm',
  'yarn',
  'bun',
  'git',
  'gh',
  'python',
  'python3',
  'rustc',
  'cargo',
  'go',
  'tsc'
])

const SAFE_NO_ARG_INFO_BINARIES: ReadonlySet<string> = new Set(['pwd', 'uname', 'whoami'])

function normalizedBinaryName(token: string, platform: NodeJS.Platform): string {
  const name = basename(platform === 'win32' ? token.replace(/\\/gu, '/') : token).toLowerCase()
  return platform === 'win32' ? name.replace(/\.(exe|cmd|bat)$/u, '') : name
}

function flagName(token: string): string {
  const eq = token.indexOf('=')
  return eq === -1 ? token : token.slice(0, eq)
}

function isSafeReadOnlyGitCommand(tokens: readonly string[]): boolean {
  let index = 1
  while (index < tokens.length) {
    const token = tokens[index]!
    const name = flagName(token)
    if (GIT_FORBIDDEN_FLAGS.has(name)) {
      return false
    }
    if (token === '-C') {
      // Allow `-C <dir>` directory targeting; require a value token.
      if (index + 1 >= tokens.length) {
        return false
      }
      index += 2
      continue
    }
    if (
      token === '--no-pager' ||
      token === '--literal-pathspecs' ||
      token === '--no-optional-locks'
    ) {
      index += 1
      continue
    }
    if (token.startsWith('-')) {
      return false
    }
    break
  }
  const subcommand = tokens[index]
  if (!subcommand) {
    return false
  }
  const rest = tokens.slice(index + 1)
  if (rest.some((arg) => GIT_FORBIDDEN_FLAGS.has(flagName(arg)))) {
    return false
  }
  if (GIT_READ_ONLY_SUBCOMMANDS.has(subcommand)) {
    return true
  }
  if (subcommand === 'branch') {
    return rest.every(
      (arg) =>
        arg === '--list' ||
        arg === '-a' ||
        arg === '-r' ||
        arg === '-v' ||
        arg === '-vv' ||
        arg === '--show-current' ||
        arg === '--all' ||
        arg === '--remotes'
    )
  }
  if (subcommand === 'remote') {
    return (
      rest.every((arg) => arg === '-v' || arg === '--verbose') ||
      (rest[0] === 'show' && rest.length <= 2) ||
      (rest[0] === 'get-url' && rest.length <= 3)
    )
  }
  if (subcommand === 'worktree') {
    return (
      rest[0] === 'list' &&
      rest.every(
        (arg, i) => i === 0 || arg === '--porcelain' || arg === '-v' || arg === '--verbose'
      )
    )
  }
  if (subcommand === 'tag') {
    return rest.length === 0 || rest.includes('-l') || rest.includes('--list')
  }
  return false
}

function isSafeReadOnlyGhCommand(tokens: readonly string[]): boolean {
  const group = tokens[1]
  const action = tokens[2]
  if (!group || !action) {
    return false
  }
  const allowedActions = GH_READ_ONLY_ACTIONS.get(group)
  if (!allowedActions?.has(action)) {
    return false
  }
  const rest = tokens.slice(3)
  return !rest.some((arg) => GH_FORBIDDEN_FLAGS.has(flagName(arg)))
}

/** True only when a single-command ACP execute permission request is provably read-only and safe without LLM review. */
export function isSafeReadOnlyExecuteFastPath(
  request: RequestPermissionRequest,
  platform: NodeJS.Platform = process.platform
): boolean {
  if (isDegradedAcpPermissionRequest(request) || hasSecurityWarningMetadata(request)) {
    return false
  }
  if (request.toolCall.kind !== 'execute' || !isRecord(request.toolCall.rawInput)) {
    return false
  }
  const command = workerApproval.readConsistentStringField(
    request.toolCall.rawInput,
    workerApproval.COMMAND_INPUT_KEYS,
    true
  )
  if (!command) {
    return false
  }
  const tokens = tokenizeSimpleCommand(command, platform)
  if (!tokens || tokens.length === 0) {
    return false
  }
  const bin = normalizedBinaryName(tokens[0]!, platform)
  if (bin === 'git') {
    return isSafeReadOnlyGitCommand(tokens)
  }
  if (bin === 'gh') {
    return isSafeReadOnlyGhCommand(tokens)
  }
  if (SAFE_NO_ARG_INFO_BINARIES.has(bin)) {
    return (
      tokens.length === 1 ||
      (bin === 'uname' && tokens.length === 2 && /^-[asmnrvp]+$/u.test(tokens[1]!))
    )
  }
  if (VERSION_ONLY_BINARIES.has(bin)) {
    return (
      tokens.length === 2 && (tokens[1] === '--version' || tokens[1] === '-v' || tokens[1] === '-V')
    )
  }
  if (bin === 'which' || bin === 'where') {
    return (
      tokens.length >= 2 &&
      tokens.length <= 4 &&
      tokens.slice(1).every((arg) => !arg.startsWith('-'))
    )
  }
  return false
}

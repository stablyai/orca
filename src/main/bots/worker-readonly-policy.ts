import { CLI_GLOBAL_VALUE_FLAGS } from '../../shared/cli/cli-argument-boundary'
import {
  BOT_CLI_PREFIX,
  chainParts,
  characterRefusal,
  type LookAroundShell,
  powerShellWordRefusal,
  shellSyntaxRefusal,
  TRAILING_REDIRECT,
  trimBlanks,
  unwrapShell,
  windowsLauncherWordRefusal,
  words
} from './bot-look-around-shell-syntax'

export const WORKER_READONLY_REFUSAL =
  'This worker is running in --readonly mode: only read-only file/search tools, read-only git commands, and orchestration reporting commands are allowed.'

const WORKER_READONLY_ORCA_PROGRAMS: ReadonlySet<string> = new Set(['orca', 'orca-dev', 'orca-ide'])

const WORKER_READONLY_GIT_BRANCH_LISTING: ReadonlySet<string> = new Set([
  '-a',
  '-l',
  '-r',
  '-v',
  '-vv',
  '--all',
  '--list',
  '--remotes',
  '--show-current',
  '--verbose',
  '--no-color'
])

/** Commands a `--readonly` worker may run: read-only file/search commands, read-only git, and
 *  orchestration reporting commands (`send`, `ask`, `task-update`, `check`, `reply`). */
const WORKER_READONLY_COMMANDS: Record<string, readonly (readonly string[])[]> = {
  orca: [
    ['orchestration', 'send'],
    ['orchestration', 'ask'],
    ['orchestration', 'task-update'],
    ['orchestration', 'check'],
    ['orchestration', 'reply']
  ],
  git: [['status'], ['diff'], ['log'], ['show'], ['rev-parse'], ['ls-files'], ['branch']],
  rg: [[]],
  grep: [[]],
  cat: [[]],
  head: [[]],
  tail: [[]],
  ls: [[]],
  wc: [[]],
  pwd: [[]],
  stat: [[]]
}

const WORKER_READONLY_REFUSED_ARGUMENTS: Record<
  string,
  (word: string, path: readonly string[]) => boolean
> = {
  orca: (word) =>
    /^--(join|download|out|offer|on|on-client)(?:=|$)/.test(word) ||
    CLI_GLOBAL_VALUE_FLAGS.some((flag) => word === `--${flag}` || word.startsWith(`--${flag}=`)),
  // `-o` writes a file for most subcommands; for ls-files it lists untracked files.
  git: (word, path) =>
    word.startsWith('-c') ||
    (/^-[^-]*o/.test(word) && path[0] !== 'ls-files') ||
    /^--(output|exec|exec-path|ext-diff|textconv|upload-pack|receive-pack|config-env)/.test(word) ||
    word.startsWith(':'),
  rg: (word) => /^--(pre(?:-glob)?|hostname-bin)(?:=|$)/.test(word)
}

const READ_TOOLS: ReadonlySet<string> = new Set([
  'Read',
  'Grep',
  'Glob',
  'LS',
  'TodoWrite',
  'ToolSearch'
])

const SHELL_TOOLS: ReadonlyMap<string, LookAroundShell> = new Map([
  ['Bash', 'bash'],
  ['PowerShell', 'powershell']
])

export type WorkerReadOnlyToolDecision =
  | { decision: 'allow' }
  | { decision: 'deny'; reason: string }

function notAllowedInReadOnlyWorker(what: string): string {
  return `This --readonly worker cannot run that: ${what}.`
}

const WORKER_READONLY_WORD_OPTIONS = {
  allowSafeDoubleQuotes: true,
  allowMultilineSingleQuotes: true,
  context: 'worker-readonly' as const
}

function isReadOnlyGitBranchArgs(args: readonly string[]): boolean {
  let hasExplicitList = false
  let positionalCount = 0
  for (const word of args) {
    if (word === '--list' || word === '-l') {
      hasExplicitList = true
      continue
    }
    if (WORKER_READONLY_GIT_BRANCH_LISTING.has(word)) {
      continue
    }
    if (!word.startsWith('-')) {
      positionalCount += 1
      continue
    }
    return false
  }
  return positionalCount === 0 || hasExplicitList
}

function workerReadOnlyPartRefusal(part: string, shell: LookAroundShell): string | null {
  const read = part.replace(TRAILING_REDIRECT[shell], '')
  const inner =
    shell === 'bash' && read.startsWith(BOT_CLI_PREFIX)
      ? `orca ${read.slice(BOT_CLI_PREFIX.length)}`
      : read
  const wordOptions = WORKER_READONLY_WORD_OPTIONS
  const parsed = words(inner, wordOptions)
  if (!parsed) {
    return shellSyntaxRefusal(inner, wordOptions)
  }
  const wordRefusal =
    (shell === 'powershell' ? powerShellWordRefusal(parsed, wordOptions) : null) ??
    (shell === 'powershell' || process.platform === 'win32'
      ? windowsLauncherWordRefusal(parsed, wordOptions)
      : null)
  if (wordRefusal !== null) {
    return wordRefusal
  }
  if (parsed.length === 0) {
    return notAllowedInReadOnlyWorker('an empty command runs nothing')
  }
  const [rawProgram, ...rest] = parsed.map((word) => word.text)
  const program = WORKER_READONLY_ORCA_PROGRAMS.has(rawProgram) ? 'orca' : rawProgram
  if (program !== 'orca' && parsed.some((word) => /[\n\r]/.test(word.text))) {
    return notAllowedInReadOnlyWorker(
      'multi-line arguments are only permitted for orchestration reporting commands'
    )
  }
  if ((program !== 'orca' || shell !== 'bash') && parsed.some((word) => word.spliced)) {
    return notAllowedInReadOnlyWorker(
      "'\\'' apostrophes are only permitted in Bash orchestration reporting commands"
    )
  }
  const allowed = Object.hasOwn(WORKER_READONLY_COMMANDS, program)
    ? WORKER_READONLY_COMMANDS[program]
    : undefined
  const path = allowed?.find((candidate) => candidate.every((word, index) => rest[index] === word))
  if (!path) {
    const end = rest.findIndex((word) => !/^[a-z][a-z-]*$/.test(word))
    const subcommand = rest.slice(0, Math.min(3, end === -1 ? 3 : end))
    return notAllowedInReadOnlyWorker(
      `"${[rawProgram, ...subcommand].join(' ')}" is not permitted in --readonly mode`
    )
  }
  const name = [rawProgram, ...path].join(' ')
  const args = rest.slice(path.length)
  const refused = args.find(
    (word) => WORKER_READONLY_REFUSED_ARGUMENTS[program]?.(word, path) === true
  )
  if (refused !== undefined) {
    return notAllowedInReadOnlyWorker(`"${refused}" is not permitted with "${name}"`)
  }
  if (program === 'git' && path[0] === 'branch' && !isReadOnlyGitBranchArgs(args)) {
    return notAllowedInReadOnlyWorker('"git branch" may only list branches')
  }
  return null
}

/** Why a shell command is not allowed for a `--readonly` worker, or null when it is. */
export function workerReadOnlyCommandRefusal(
  command: string,
  shell: LookAroundShell = 'bash'
): string | null {
  const unwrapped = shell === 'bash' ? unwrapShell(command) : trimBlanks(command)
  const characters = characterRefusal(unwrapped, WORKER_READONLY_WORD_OPTIONS)
  if (characters !== null) {
    return characters
  }
  const parts = chainParts(unwrapped, WORKER_READONLY_WORD_OPTIONS)
  for (const part of parts) {
    const refusal = workerReadOnlyPartRefusal(part, shell)
    if (refusal !== null) {
      return parts.length > 1 ? `${refusal} Refused part: ${part || '(empty)'}` : refusal
    }
  }
  return null
}

export function workerReadOnlyCommandAllowed(
  command: string,
  shell: LookAroundShell = 'bash'
): boolean {
  return workerReadOnlyCommandRefusal(command, shell) === null
}

export function workerReadOnlyShellDecision(
  command: unknown,
  shells: readonly LookAroundShell[]
): WorkerReadOnlyToolDecision {
  for (const shell of shells) {
    const refusal =
      typeof command === 'string'
        ? workerReadOnlyCommandRefusal(command, shell)
        : notAllowedInReadOnlyWorker('the command is missing')
    if (refusal !== null) {
      return { decision: 'deny', reason: refusal }
    }
  }
  return { decision: 'allow' }
}

export function workerReadOnlyToolDecision(
  toolName: string,
  input: unknown
): WorkerReadOnlyToolDecision {
  if (READ_TOOLS.has(toolName)) {
    return { decision: 'allow' }
  }
  const shell = SHELL_TOOLS.get(toolName)
  if (shell && typeof input === 'object' && input !== null && 'command' in input) {
    return workerReadOnlyShellDecision(input.command, [shell])
  }
  return {
    decision: 'deny',
    reason: `This --readonly worker cannot use the ${toolName} tool. Only read-only file/search tools, read-only git commands, and orchestration reporting commands are allowed.`
  }
}

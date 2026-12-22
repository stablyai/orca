import { CLI_BOOLEAN_FLAGS, CLI_GLOBAL_VALUE_FLAGS } from '../../shared/cli/cli-argument-boundary'
import { availableChatAppCommands } from '../../shared/connectors/chat-app-registry'
import { appOrcaCliLauncher, plainOrcaCliLauncherPath } from './bot-orca-cli-command'
import {
  BOT_CLI_PREFIX,
  characterRefusal,
  type LookAroundShell,
  powerShellWordRefusal,
  shellSyntaxRefusal,
  TRAILING_REDIRECT,
  windowsLauncherWordRefusal,
  words
} from './bot-look-around-shell-syntax'

/** Read-only commands, by program then subcommand words; the subcommand must come first. */
const READ_COMMANDS: Record<string, readonly (readonly string[])[]> = {
  orca: [
    ...availableChatAppCommands().flatMap((app) =>
      (['find', 'read', 'check'] as const)
        .filter((verb) => !app.verbs || app.verbs.includes(verb))
        .map((verb) => [app.command!, verb])
    ),
    ['bot', 'connectors'],
    ['bot', 'list'],
    ['bot', 'chats'],
    ['bot', 'item', 'list'],
    ['bot', 'item', 'show'],
    ['bot', 'work', 'list'],
    ['linear', 'issue'],
    ['linear', 'search'],
    ['linear', 'list-issues'],
    ['bot', 'suggest'],
    ['automations', 'list'],
    ['automations', 'show'],
    ['repo', 'list'],
    ['worktree', 'ps'],
    ['worktree', 'list']
  ],
  gh: [
    ['pr', 'view'],
    ['pr', 'list'],
    ['pr', 'checks'],
    ['pr', 'diff'],
    ['issue', 'view'],
    ['issue', 'list'],
    ['run', 'view'],
    ['run', 'list']
  ],
  git: [['log'], ['show'], ['diff'], ['status'], ['branch'], ['rev-parse'], ['ls-files']]
}

/** Arguments that make an otherwise-read command write, run something, or send something. */
const REFUSED_ARGUMENTS: Record<string, (word: string) => boolean> = {
  // Joining a channel, saving a downloaded file, showing a Connect card, and reaching another Orca.
  orca: (word) =>
    /^--(join|download|out|offer)/.test(word) ||
    CLI_GLOBAL_VALUE_FLAGS.some((flag) => word === `--${flag}` || word.startsWith(`--${flag}=`)),
  // Bundled short flags (`-iXPOST`, `-if`) count: any single-dash word naming X, f or F.
  gh: (word) => /^--(method|input|field|raw-field)/.test(word) || /^-[^-]*[XfF]/.test(word),
  // Output files, external programs, and pathspec magic.
  git: (word) =>
    word.startsWith('-c') ||
    /^-[^-]*o/.test(word) ||
    /^--(output|exec|ext-diff|textconv|upload-pack|receive-pack)/.test(word) ||
    word.startsWith(':')
}

/** The only repo values gh may take: `owner/repo`, or `github.com/owner/repo`. */
const GITHUB_REPO = /^(?:github\.com\/)?[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/
/** The only URLs gh may take. */
const GITHUB_URL = /^https:\/\/github\.com\//

/** gh reads only github.com, by allow-list: any other repo or URL is a host gh would contact. */
function ghStaysOnGitHub(args: readonly string[]): boolean {
  return args.every((word, index) => {
    const previous = args[index - 1]
    if (previous === '-R' || previous === '--repo') {
      return GITHUB_REPO.test(word)
    }
    if (word.startsWith('--repo=')) {
      return GITHUB_REPO.test(word.slice('--repo='.length))
    }
    // `--web`/`--web=<bool>` opens a browser on the owner's machine; `-Rhost/o/r` or a bundle hides a value.
    if (
      word === '--web' ||
      word.startsWith('--web=') ||
      (/^-[^-]*[Rw]/.test(word) && word !== '-R')
    ) {
      return false
    }
    return !word.includes('://') || GITHUB_URL.test(word)
  })
}

/** `git branch` only lists: with these, or none. */
const GIT_BRANCH_LISTING: ReadonlySet<string> = new Set(['-a', '-r', '--all', '--remotes'])

export function notARead(what: string): string {
  return `Looking around can only read: ${what}. Suggest this as a next step instead.`
}

/** The words the CLI reads as the command path, as its parser does: a flag that isn't boolean takes
 *  the next word as its value, so `--bot open` names a bot while `--json open` is still `open`. */
function cliPositionalWords(args: readonly string[]): string[] {
  const positional: string[] = []
  for (let index = 0; index < args.length; index++) {
    const word = args[index]
    if (!word.startsWith('--')) {
      positional.push(word)
    } else if (
      !word.includes('=') &&
      !CLI_BOOLEAN_FLAGS.has(word.slice(2)) &&
      index + 1 < args.length &&
      !args[index + 1].startsWith('--')
    ) {
      index++
    }
  }
  return positional
}

function readCommands(program: string): readonly (readonly string[])[] | undefined {
  return Object.hasOwn(READ_COMMANDS, program) ? READ_COMMANDS[program] : undefined
}

const BARE_PROGRAM = /^[A-Za-z][A-Za-z0-9._-]*$/
/** Stops before any attached value, which may be a path or a credential. */
const LEADING_FLAG = /^(?:--[A-Za-z0-9-]*|-[A-Za-z0-9])/

/** The words after the program that read as subcommands, at most three. */
function subcommandWords(rest: readonly string[]): string[] {
  const end = rest.findIndex((word) => !/^[a-z][a-z-]*$/.test(word))
  return rest.slice(0, Math.min(3, end === -1 ? 3 : end))
}

function disallowedCommandRefusal(program: string, rest: readonly string[]): string {
  const flag = readCommands(program) && LEADING_FLAG.exec(rest[0] ?? '')?.[0]
  return notARead(
    flag
      ? `"${program}" takes its subcommand first ("${flag}" isn't allowed before it)`
      : `"${[program, ...subcommandWords(rest)].join(' ')}" isn't a read`
  )
}

/** Refuses a part that isn't plain words: by its command when no quoting could make that a read,
 *  else by its shell syntax. */
function unparsedCommandRefusal(command: string): string {
  // The program and the three words `subcommandWords` may take.
  const [program, ...rest] = command.split(/[ \t]+/, 4)
  const sub = subcommandWords(rest)
  const couldBeRead =
    !LEADING_FLAG.test(rest[0] ?? '') &&
    readCommands(program)?.some((path) =>
      path.every((word, index) => index >= sub.length || sub[index] === word)
    )
  return BARE_PROGRAM.test(program) && !couldBeRead
    ? disallowedCommandRefusal(program, rest)
    : shellSyntaxRefusal(command)
}

/** The exact app launcher path at the start of `read`, as its own word, or null. */
function launcherPrefixLength(read: string): number {
  if (process.platform === 'win32') {
    return 0
  }
  const launcher = plainOrcaCliLauncherPath(appOrcaCliLauncher())
  if (!launcher) {
    return 0
  }
  for (const form of [launcher, `'${launcher}'`]) {
    if (
      read.startsWith(form) &&
      (read.length === form.length || read[form.length] === ' ' || read[form.length] === '\t')
    ) {
      return form.length
    }
  }
  return 0
}

/** Why one part of a chain is not a read the run may make, or null when it is. */
export function lookAroundPartRefusal(part: string, shell: LookAroundShell): string | null {
  const read = part.replace(TRAILING_REDIRECT[shell], '')
  const literal = shell === 'bash' ? launcherPrefixLength(read) : 0
  const inner =
    literal > 0
      ? `orca${read.slice(literal)}`
      : shell === 'bash' && read.startsWith(BOT_CLI_PREFIX)
        ? `orca ${read.slice(BOT_CLI_PREFIX.length)}`
        : read
  const characters = characterRefusal(inner)
  if (characters !== null) {
    return characters
  }
  const parsed = words(inner)
  if (!parsed) {
    return unparsedCommandRefusal(inner)
  }
  if (parsed.length === 0) {
    return notARead('an empty command runs nothing')
  }
  const [program, ...rest] = parsed.map((word) => word.text)
  // A bare name, so PATH picks the real program, not `./gh` or `node_modules/.bin/git`; an
  // environment assignment (`FOO=1 gh`) is no name at all.
  const path = readCommands(program)?.find((candidate) =>
    candidate.every((word, index) => rest[index] === word)
  )
  if (!path) {
    return disallowedCommandRefusal(program, rest)
  }
  const wordRefusal =
    (shell === 'powershell' ? powerShellWordRefusal(parsed) : null) ??
    (shell === 'powershell' || process.platform === 'win32'
      ? windowsLauncherWordRefusal(parsed)
      : null)
  if (wordRefusal !== null) {
    return wordRefusal
  }
  const name = [program, ...path].join(' ')
  const args = rest.slice(path.length)
  const refused = args.find((word) => REFUSED_ARGUMENTS[program]?.(word) === true)
  if (refused !== undefined) {
    const label = refused.startsWith('--') ? refused.split('=', 1)[0] : refused
    return notARead(`"${label}" makes "${name}" more than a read`)
  }
  if (name === 'orca bot chats' && cliPositionalWords(args).includes('open')) {
    return notARead('"orca bot chats open" changes which tabs are open')
  }
  if (program === 'gh' && !ghStaysOnGitHub(args)) {
    return notARead(`"${name}" may only read github.com, without --web`)
  }
  if (path[0] === 'branch' && !args.every((word) => GIT_BRANCH_LISTING.has(word))) {
    return notARead('"git branch" may only list branches')
  }
  return null
}

/** A selector flag, however its part reads: its value may be a pairing credential. */
export const SELECTOR_FLAG = new RegExp(`--(?:${CLI_GLOBAL_VALUE_FLAGS.join('|')})(?![A-Za-z0-9-])`)

// What a gh command line is about: its repository, and whether only a person may do it.
import { readFileSync } from 'node:fs'
import { GITHUB_REPOSITORY_PATTERN } from '#shared/bots/connectors/bot-github-sign-in'

type GhTarget =
  | { kind: 'repository'; repository: string }
  /** Another GitHub server, which the Orca app isn't on. */
  | { kind: 'elsewhere' }
  | { kind: 'unnamed' }

const REPOSITORY_URL =
  /^(?:https?:\/\/|ssh:\/\/)?(?:[^@/\s]+@)?([\w.-]+)(?::\d+(?=\/))?[/:]([^/\s]+\/[^/?#\s]+)(?:[/?#]\S*)?$/
const isLink = (value: string) =>
  /^(https?:\/\/|ssh:\/\/|[^@/\s]+@)/.test(value) && REPOSITORY_URL.test(value)
const GITHUB_HOSTS = new Set(['github.com', 'www.github.com', 'ssh.github.com'])

/** `owner/name`, `host/owner/name` or a GitHub link, as gh's own -R takes it. */
export function repositoryNamed(value: string): GhTarget {
  const link = isLink(value) ? REPOSITORY_URL.exec(value) : null
  const parts = value.split('/')
  const host = link?.[1] ?? (parts.length === 3 ? parts[0] : 'github.com')
  const repository = (link?.[2] ?? parts.slice(-2).join('/')).replace(/\.git$/, '')
  if (!GITHUB_HOSTS.has(host?.toLowerCase() ?? '')) {
    return { kind: 'elsewhere' }
  }
  return GITHUB_REPOSITORY_PATTERN.test(repository)
    ? { kind: 'repository', repository }
    : { kind: 'unnamed' }
}

/** Every value a flag is given, in any of the spellings gh takes. */
function flagValues(args: readonly string[], short: string | null, long: string): string[] {
  return args.flatMap((given, index) => {
    // gh takes its one-letter flags together: -if is -i and -f.
    const arg = /^-i[fFHqX]/.test(given) ? `-${given.slice(2)}` : given
    if (arg === long || (short !== null && arg === short)) {
      return args[index + 1] === undefined ? [] : [args[index + 1]!]
    }
    if (arg.startsWith(`${long}=`)) {
      return [arg.slice(long.length + 1)]
    }
    return short !== null && arg.startsWith(short) && !arg.startsWith('--')
      ? [arg.slice(short.length).replace(/^=/, '')]
      : []
  })
}

// A link after any other flag is that flag's value (a comment's text, say), not what it is about.
const FLAGS_WITHOUT_VALUE = new Set(['--web', '-w', '--comments'])

/** gh takes -R before its command too; the command then comes first here. */
export function commandFirst(args: readonly string[]): readonly string[] {
  const [first, second] = args
  if ((first === '-R' || first === '--repo') && second !== undefined) {
    return [...commandFirst(args.slice(2)), first, second]
  }
  return first !== undefined && /^(-R.|--repo=)/.test(first)
    ? [...commandFirst(args.slice(1)), first]
    : args
}

export function ghTarget(
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  folderRemote: string | null
): GhTarget {
  const [host] = flagValues(args, null, '--hostname')
  if ((host ?? env.GH_HOST ?? 'github.com').toLowerCase() !== 'github.com') {
    return { kind: 'elsewhere' }
  }
  const link = (arg: string, index: number) => {
    const before = args[index - 1] ?? ''
    return isLink(arg) && (!before.startsWith('-') || FLAGS_WITHOUT_VALUE.has(before))
  }
  const named =
    flagValues(args, '-R', '--repo').at(-1) ??
    (args[0] === 'api' ? apiRepository(args) : args.find(link)) ??
    (args[0] === 'repo'
      ? args.slice(2).find((arg) => GITHUB_REPOSITORY_PATTERN.test(arg))
      : null) ??
    env.GH_REPO ??
    folderRemote
  return named ? repositoryNamed(named) : { kind: 'unnamed' }
}

function apiRepository(args: readonly string[]): string | null {
  const path = args
    .map((arg) => /^(?:https:\/\/api\.github\.com)?\/?repos\/([^/{}:]+\/[^/?{}:]+)/.exec(arg)?.[1])
    .find(Boolean)
  if (path) {
    return path
  }
  const field = (name: string) =>
    args.map((arg) => new RegExp(`^${name}=([\\w.-]+)$`).exec(arg)?.[1]).find(Boolean)
  const inline = /repository\(\s*owner:\s*"([\w-]+)"\s*,?\s*name:\s*"([\w.-]+)"/.exec(
    args.join(' ')
  )
  const owner = field('owner') ?? inline?.[1]
  const name = field('name') ?? field('repo') ?? inline?.[2]
  return owner && name ? `${owner}/${name}` : null
}

export const PERSON_ONLY =
  "orca-bots doesn't approve or merge pull requests. Ask a person to do it on GitHub."

/** Approving or merging, as gh's own command or through `gh api`. `stdin` is read only for a body
 *  that comes from there. An api call whose body can't be read counts as one. */
export function onlyAPersonMay(args: readonly string[], stdin: () => string): boolean {
  const words = args.filter((arg) => !arg.startsWith('-'))
  if (args[0] === 'pr') {
    const verb = args.slice(1).find((arg, i, rest) => {
      const after = rest[i - 1]
      return !arg.startsWith('-') && after !== '-R' && after !== '--repo'
    })
    return (
      (verb === 'merge' && !args.includes('--help')) ||
      (verb === 'review' && args.some((arg) => /^(--approve(=.*)?|-[cr]*a.*)$/.test(arg)))
    )
  }
  if (args[0] !== 'api') {
    return false
  }
  const path = words.find((word) => /(^|\/)(repos|repositories)\/|graphql\/?$/.test(word)) ?? ''
  const pathname = (path.split('?')[0] ?? '').replace(/\/+$/, '')
  if (/\/pulls\/[^/]+\/merge$/i.test(pathname)) {
    return !/^(get|head)$/i.test(flagValues(args, '-X', '--method').at(-1) ?? 'GET')
  }
  const isReview = /\/pulls\/[^/]+\/reviews(\/[^/]+\/events)?$/i.test(pathname)
  const isGraphql = /(^|\/)graphql$/i.test(pathname)
  if (!isReview && !isGraphql) {
    return false
  }
  const body = requestBody(args, stdin)
  if (body === null) {
    return true
  }
  // The event itself, as a field, in a query or in JSON; never the word in a comment's text.
  const approves = /^[\w[\]]+=APPROVE$|\bevent:\s*APPROVE\b|"APPROVE"/im.test(body)
  return isReview
    ? approves
    : /\b(mergePullRequest|enablePullRequestAutoMerge|enqueuePullRequest)\b/.test(body) ||
        (approves && /\b(add|submit)PullRequestReview\b/.test(body))
}

/** The fields and files a `gh api` call sends, as one text; null when one can't be read. */
function requestBody(args: readonly string[], stdin: () => string): string | null {
  const read = (file: string) => (file === '-' ? stdin() : readFileSync(file, 'utf8'))
  try {
    return [
      ...flagValues(args, '-f', '--raw-field'),
      ...flagValues(args, '-F', '--field').map((field) => {
        const file = /^[^=]+=@(.+)$/s.exec(field)?.[1]
        return file === undefined ? field : read(file)
      }),
      ...flagValues(args, null, '--input').map(read)
    ].join('\n')
  } catch {
    return null
  }
}

/** Would print the sign-in, which then stays in the chat and works outside this command's checks. */
export function printsSignIn(args: readonly string[]): boolean {
  return (
    args[0] === 'auth' &&
    (args[1] === 'token' ||
      (args[1] === 'status' && args.some((arg) => /^(--show-token|-[a-z]*t)/.test(arg))))
  )
}

/** Needs no repository and no sign-in, or is about the person's own sign-ins. */
export function needsNoSignIn(args: readonly string[]): boolean {
  const [command, verb] = args
  return (
    command === undefined ||
    args.includes('--help') ||
    args.includes('-h') ||
    ['--version', 'version', 'help', 'completion', 'config', 'alias', 'extension'].includes(
      command
    ) ||
    (command === 'auth' && verb !== 'status' && verb !== 'token')
  )
}

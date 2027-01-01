// What a gh command line is about: its repository, and whether only a person may do it.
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

// A link or a name that follows one of these is somebody's words, not what the command is about.
const TEXT_FLAG = /^(-b|--body|-t|--title|-n|--notes|--subject|--description|-S|--search)$/
const CLOSING_TEXT_FLAG = /^(-c|--comment)$/
const REPO_VALUE_FLAG =
  /^(-[dhq]|--(homepage|jq|template|(default-)?branch|(add|remove)-topic|source|remote|team))$/
const API_VALUE_FLAG =
  /^(-i?[fFHqtpX]|--(raw-field|field|header|method|jq|template|preview|input|hostname|cache))$/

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
  // gh would send the sign-in unencrypted.
  if (args[0] === 'api' && apiWords(args).some((word) => /^http:/i.test(word))) {
    return { kind: 'elsewhere' }
  }
  const closes = args.includes('close') || args.includes('reopen')
  const itself = args.filter((_, index) => {
    const before = args[index - 1] ?? ''
    return !(
      TEXT_FLAG.test(before) ||
      (closes && CLOSING_TEXT_FLAG.test(before)) ||
      (args[0] === 'repo' && REPO_VALUE_FLAG.test(before))
    )
  })
  const named =
    flagValues(args, '-R', '--repo').at(-1) ??
    (args[0] === 'api' ? apiRepository(args) : itself.find(isLink)) ??
    (args[0] === 'repo'
      ? itself.slice(2).find((arg) => GITHUB_REPOSITORY_PATTERN.test(arg))
      : null) ??
    env.GH_REPO ??
    folderRemote
  return named ? repositoryNamed(named) : { kind: 'unnamed' }
}

/** A `gh api` call without its flags and their values. */
function apiWords(args: readonly string[]): string[] {
  return args.filter(
    (arg, index) => !arg.startsWith('-') && !API_VALUE_FLAG.test(args[index - 1] ?? '')
  )
}

function apiRepository(args: readonly string[]): string | null {
  const path = apiWords(args)
    .map((arg) => /^(?:https:\/\/api\.github\.com)?\/?repos\/([^/{}:]+\/[^/?{}:]+)/.exec(arg)?.[1])
    .find(Boolean)
  if (path) {
    return path
  }
  const fields = [...flagValues(args, '-f', '--raw-field'), ...flagValues(args, '-F', '--field')]
  const inline = /\brepository\(([^)]*)\)/.exec(fields.join(' '))?.[1] ?? ''
  const field = (name: string) =>
    fields.map((given) => new RegExp(`^${name}=([\\w.-]+)$`).exec(given)?.[1]).find(Boolean) ??
    new RegExp(`\\b${name}:\\s*"([\\w.-]+)"`).exec(inline)?.[1]
  const owner = field('owner')
  const name = field('name') ?? field('repo')
  return owner && name ? `${owner}/${name}` : null
}

export const PERSON_ONLY =
  "orca-bots doesn't approve or merge pull requests. Ask a person to do it on GitHub."

/** Approving or merging, as gh's own command or through `gh api`. `read` gives a file the call names
 *  ('-' is stdin). An api call whose body can't be read counts as one. */
export function onlyAPersonMay(args: readonly string[], read: (file: string) => string): boolean {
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
  const path =
    apiWords(args).find((word) => /(^|\/)(repos|repositories)\/|graphql\/?$/.test(word)) ?? ''
  const pathname = (path.split('?')[0] ?? '').replace(/\/+$/, '')
  if (/\/pulls\/[^/]+\/merge$/i.test(pathname)) {
    return !/^(get|head)$/i.test(flagValues(args, '-X', '--method').at(-1) ?? 'GET')
  }
  const isReview = /\/pulls\/[^/]+\/reviews(\/[^/]+\/events)?$/i.test(pathname)
  const isGraphql = /(^|\/)graphql$/i.test(pathname)
  if (!isReview && !isGraphql) {
    return false
  }
  const sent = requestFields(args, read)
  if (sent === null) {
    return true
  }
  // The event itself, never the word in a comment's text.
  if (isReview) {
    return sent.some((field) => /^event=APPROVE\s*$/i.test(field))
  }
  const query = sent.filter((field) => field.startsWith('query=')).join('\n')
  return (
    /\b(mergePullRequest|enablePullRequestAutoMerge|enqueuePullRequest)(\s|,|#.*\n)*\(/.test(
      query
    ) ||
    (/\b(add|submit)PullRequestReview\b/.test(query) &&
      // A query may name its variable anything.
      (/(\bevent\s*:|\bPullRequestReviewEvent!?\s*=)\s*APPROVE\b/.test(query) ||
        sent.some((field) => /^[\w[\]]+=APPROVE\s*$/.test(field))))
  )
}

/** What a `gh api` call sends, as `name=value` each; null when a file can't be read. */
function requestFields(args: readonly string[], read: (file: string) => string): string[] | null {
  try {
    return [
      ...flagValues(args, '-f', '--raw-field'),
      ...flagValues(args, '-F', '--field').map((field) => {
        const [, name, file] = /^([^=]+)=@(.+)$/s.exec(field) ?? []
        return file === undefined ? field : `${name}=${read(file)}`
      }),
      ...flagValues(args, null, '--input').flatMap((file) => jsonFields(read(file)))
    ]
  } catch {
    return null
  }
}

/** Every text in a JSON body, escapes decoded, named as gh's own fields name it: `variables[in][event]`. */
function jsonFields(body: string, under = ''): string[] {
  const texts = (name: string, value: unknown): string[] =>
    typeof value === 'string'
      ? // Variables may come as JSON in a text.
        [`${name}=${value}`, ...(name === 'variables' ? jsonFields(value, name) : [])]
      : Object.entries(value ?? {}).flatMap(([key, inner]) =>
          texts(name ? `${name}[${key}]` : key, inner)
        )
  let parsed: unknown
  try {
    parsed = JSON.parse(body.replace(/^\uFEFF/, ''))
  } catch {
    // No JSON, which GitHub refuses itself.
    return [body]
  }
  return texts(under, parsed)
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
    // Before a value it is --homepage or --hostname.
    args.at(-1) === '-h' ||
    ['--version', 'version', 'help', 'completion', 'config', 'alias', 'extension'].includes(
      command
    ) ||
    (command === 'auth' && verb !== 'status' && verb !== 'token')
  )
}

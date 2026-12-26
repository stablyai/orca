import { foldGitHubWwwRemoteHost } from '../../../../shared/git/remotes/git-remote-host-alias'

const SCP_REPO_RE = /^[^/\s@]+@([^/\s:]+):(.+)$/

// Common value-taking gh options whose separate values must not be misread as flags (e.g. `--title -R...`).
const GH_OTHER_VALUE_FLAGS = new Set([
  '--title',
  '-t',
  '--body',
  '-b',
  '--body-file',
  '-F',
  '--base',
  '-B',
  '--head',
  '-H',
  '--label',
  '-l',
  '--assignee',
  '-a',
  '--reviewer',
  '-r',
  '--milestone',
  '-m',
  '--project',
  '-p',
  '--jq',
  '-q',
  '--template',
  '--field',
  '--raw-field',
  '-f',
  '--header',
  '--input',
  '--cache',
  '--preview',
  '--method',
  '-X',
  '--comment',
  '--state',
  '-s',
  '--json',
  '--limit',
  '-L',
  '--search',
  '-S',
  '--author',
  '-A',
  '--reason',
  '--subject',
  '--match-head-commit',
  '--ref',
  '--workflow',
  '-w',
  '--branch',
  '--commit',
  '--dir',
  '-D',
  '--pattern',
  '--name',
  '-n',
  '--user',
  '-u'
])

function hasGhHostnameFlag(args: readonly string[]): boolean {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]
    if (arg === '--') {
      break
    }
    if (arg === '--hostname' || arg.startsWith('--hostname=')) {
      return true
    }
    if (GH_OTHER_VALUE_FLAGS.has(arg)) {
      i += 1
    }
  }
  return false
}

function extractGhRepoHostname(value: string | undefined): string | undefined {
  const trimmed = value?.trim()
  if (!trimmed) {
    return undefined
  }
  if (trimmed.includes('://')) {
    try {
      const parsed = new URL(trimmed)
      if (!parsed.hostname || parsed.pathname.split('/').filter(Boolean).length < 2) {
        return undefined
      }
      // gh targets the API hostname without SSH/HTTP transport ports; fold github.com aliases.
      return foldGitHubWwwRemoteHost(parsed.hostname)
    } catch {
      return undefined
    }
  }
  const scp = SCP_REPO_RE.exec(trimmed)
  if (scp && scp[2].split('/').filter(Boolean).length >= 2) {
    return foldGitHubWwwRemoteHost(scp[1])
  }
  const parts = trimmed.split('/')
  if (parts.length === 3 && parts.every(Boolean)) {
    return parts[0]
  }
  return undefined
}

function readGhRepoFlagAt(
  args: readonly string[],
  index: number
): { value: string | undefined; nextIndex: number } | null {
  const arg = args[index]
  if (arg === '--repo' || arg === '-R') {
    return { value: args[index + 1], nextIndex: index + 1 }
  }
  if (arg.startsWith('--repo=')) {
    return { value: arg.slice('--repo='.length), nextIndex: index }
  }
  if (arg.startsWith('-R=')) {
    return { value: arg.slice('-R='.length), nextIndex: index }
  }
  if (arg.startsWith('-R') && arg.length > 2 && !arg.startsWith('-R-')) {
    // Attached -R values also participate in host extraction and bound-account checks.
    return { value: arg.slice(2), nextIndex: index }
  }
  return null
}

function hostQualifiedGhRepoValue(value: string, host: string): string {
  if (
    value.includes('://') ||
    extractGhRepoHostname(value) !== undefined ||
    value.split('/').length !== 2
  ) {
    return value
  }
  return `${host}/${value}`
}

/** Pin API and repo shorthand to the requested host; SSH calls have no cwd to supply it. */
export function applyGhHostToArgs(args: string[], host?: string): string[] {
  if (!host) {
    return args
  }
  let result = args
  if (result[0] === 'api' && !hasGhHostnameFlag(result)) {
    result = ['api', '--hostname', host, ...result.slice(1)]
  }
  // Qualify github.com too: GH_HOST can redirect bare OWNER/REPO values.
  // Leave attached -R forms alone to avoid rewriting free-text flag values.
  const qualified: string[] = []
  for (let i = 0; i < result.length; i += 1) {
    const arg = result[i]
    if (arg === '--') {
      qualified.push(...result.slice(i))
      break
    }
    if (arg === '--repo' || arg === '-R') {
      qualified.push(arg)
      const value = result[i + 1]
      if (value !== undefined) {
        qualified.push(hostQualifiedGhRepoValue(value, host))
        i += 1
      }
      continue
    }
    if (arg.startsWith('--repo=')) {
      qualified.push(`--repo=${hostQualifiedGhRepoValue(arg.slice('--repo='.length), host)}`)
      continue
    }
    if (GH_OTHER_VALUE_FLAGS.has(arg) && i + 1 < result.length) {
      qualified.push(arg, result[i + 1])
      i += 1
      continue
    }
    qualified.push(arg)
  }
  return qualified
}

export function explicitGhHostname(args: readonly string[]): string | undefined {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]
    if (arg === '--') {
      break
    }
    if (arg === '--hostname') {
      const value = args[i + 1]?.trim()
      return value || undefined
    }
    if (arg.startsWith('--hostname=')) {
      const value = arg.slice('--hostname='.length).trim()
      return value || undefined
    }
    if (GH_OTHER_VALUE_FLAGS.has(arg)) {
      i += 1
    }
  }
  return undefined
}

export function explicitGhRepoHostname(args: readonly string[]): string | undefined {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]
    if (arg === '--') {
      break
    }
    if (arg === '--hostname' || GH_OTHER_VALUE_FLAGS.has(arg)) {
      i += 1
      continue
    }
    const repoFlag = readGhRepoFlagAt(args, i)
    if (!repoFlag) {
      continue
    }
    i = repoFlag.nextIndex
    const host = extractGhRepoHostname(repoFlag.value)
    if (host) {
      return host
    }
  }
  return undefined
}

/** Every host named in argv (`--hostname`, `--repo HOST/OWNER/REPO` or URL, attached `-R…`), lowercased. */
export function collectGhArgvHostSignals(args: readonly string[]): string[] {
  const hosts: string[] = []
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]
    if (arg === '--') {
      break
    }
    if (arg === '--hostname') {
      const value = args[i + 1]?.trim()
      if (value) {
        hosts.push(value.toLowerCase())
      }
      i += 1
      continue
    }
    if (arg.startsWith('--hostname=')) {
      const value = arg.slice('--hostname='.length).trim()
      if (value) {
        hosts.push(value.toLowerCase())
      }
      continue
    }
    if (GH_OTHER_VALUE_FLAGS.has(arg)) {
      i += 1
      continue
    }
    const repoFlag = readGhRepoFlagAt(args, i)
    if (!repoFlag) {
      continue
    }
    i = repoFlag.nextIndex
    const host = extractGhRepoHostname(repoFlag.value)
    if (host) {
      hosts.push(host.toLowerCase())
    }
  }
  return hosts
}

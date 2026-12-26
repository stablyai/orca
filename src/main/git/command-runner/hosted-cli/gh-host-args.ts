const SCP_REPO_RE = /^[^/\s@]+@([^/\s:]+):(.+)$/

function hasGhHostnameFlag(args: readonly string[]): boolean {
  for (const arg of args) {
    if (arg === '--') {
      break
    }
    if (arg === '--hostname' || arg.startsWith('--hostname=')) {
      return true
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
      return parsed.protocol === 'ssh:' && parsed.port === '22' ? parsed.hostname : parsed.host
    } catch {
      return undefined
    }
  }
  const scp = SCP_REPO_RE.exec(trimmed)
  if (scp && scp[2].split('/').filter(Boolean).length >= 2) {
    return scp[1]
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
    qualified.push(arg)
  }
  return qualified
}

export function explicitGhHostname(args: readonly string[]): string | undefined {
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--') {
      break
    }
    if (args[i] === '--hostname') {
      const value = args[i + 1]?.trim()
      return value || undefined
    }
    if (args[i].startsWith('--hostname=')) {
      const value = args[i].slice('--hostname='.length).trim()
      return value || undefined
    }
  }
  return undefined
}

export function explicitGhRepoHostname(args: readonly string[]): string | undefined {
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--') {
      break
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
    if (args[i] === '--') {
      break
    }
    if (args[i] === '--hostname') {
      const value = args[i + 1]?.trim()
      if (value) {
        hosts.push(value.toLowerCase())
      }
      i += 1
      continue
    }
    if (args[i].startsWith('--hostname=')) {
      const value = args[i].slice('--hostname='.length).trim()
      if (value) {
        hosts.push(value.toLowerCase())
      }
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

import type { HostAgent } from '../bridge/host-contract'

export type OrgProject = {
  /** A checkout path or a remote URL, as the Engine stores it. */
  repo: string | null
  folder: string | null
  /** The remote behind `repo`; null when it could not be read. */
  remoteUrl: string | null
}

/** What is known about the active org, to tell its seat-named workers from other orgs'. */
export type WorkerOrg = {
  /** From `orgTicketIds`. */
  ticketIds: ReadonlySet<string>
  /** Empty when the org has none or the Engine could not be read. */
  projects: readonly OrgProject[]
  /** Git remote URL of each pane's folder, by pane id. */
  remotes: ReadonlyMap<string, string>
}

export type WorkerPlacement = 'org' | 'other' | 'unassigned'

/** `host/path` in lower case, equal for the ssh, scp and https forms; null for a local path. */
export function remoteKey(url: string): string | null {
  const trimmed = url.trim()
  if (/^[a-z]:[\\/]/i.test(trimmed)) {
    return null
  }
  let host: string | undefined
  let path: string | undefined
  if (trimmed.includes('://')) {
    try {
      // Ports are dropped: ssh and https reach one server on different ones.
      ;({ hostname: host, pathname: path } = new URL(trimmed))
    } catch {
      return null
    }
  } else {
    ;[, host, path] = /^(?:[^@\s:/\\]+@)?([^:\s/\\]+):(.+)$/.exec(trimmed) ?? []
  }
  const server = host
    ?.toLowerCase()
    .replace(/^(?:alt)?ssh\.(github\.com|gitlab\.com|bitbucket\.org)$/, '$1')
    // The usual spelling of a per-account SSH Host alias, such as `github.com-work`.
    .replace(/^(github\.com|gitlab\.com|bitbucket\.org)-.+$/, '$1')
  const repository = path
    ?.toLowerCase()
    .replace(/^\/+|\/+$/g, '')
    .replace(/\.git$/, '')
  return server && repository ? `${server}/${repository}` : null
}

/** Why: a dotless host is an SSH alias only ~/.ssh/config can expand, so it may be the same server. */
export function maybeSameRemote(left: string, right: string): boolean {
  const [leftHost, leftPath] = split(left)
  const [rightHost, rightPath] = split(right)
  const alias = !leftHost.includes('.') || !rightHost.includes('.')
  return leftPath === rightPath && (leftHost === rightHost || alias)
}

function split(key: string): [host: string, path: string] {
  const slash = key.indexOf('/')
  return [key.slice(0, slash), key.slice(slash)]
}

// Why: hosts may be Windows or remote, so paths compare by text with either separator.
function normalizePath(path: string): string {
  const slashed = path.replace(/\\/g, '/').replace(/\/+$/, '')
  return /^(?:[a-z]:(?:\/|$)|\/\/)/i.test(slashed) ? slashed.toLowerCase() : slashed
}

function isInside(cwd: string, folder: string): boolean {
  const path = normalizePath(cwd)
  const root = normalizePath(folder)
  return root !== '' && (path === root || path.startsWith(`${root}/`))
}

/** Ids a seat name may carry for the org's tickets: `19`, `T-19`, and a title's own `Q-387:` prefix. */
export function orgTicketIds(
  tickets: readonly { number: number; title: string }[]
): ReadonlySet<string> {
  return new Set(
    tickets.flatMap(({ number, title }) => {
      const titled = /^\s*([a-z][a-z0-9]*-\d+):/i.exec(title)?.[1]
      return [String(number), `T-${number}`, ...(titled ? [titled.toUpperCase()] : [])]
    })
  )
}

/** Whether a seat-named worker belongs to the org; `unassigned` when nothing settles it. */
export function placeWorker(
  agent: Pick<HostAgent, 'paneId' | 'cwd'>,
  ticketId: string | null,
  { ticketIds, projects, remotes }: WorkerOrg
): WorkerPlacement {
  const { cwd } = agent
  const roots = projects.flatMap(({ repo, folder }) => [folder, repo && !remoteKey(repo) && repo])
  if (cwd && roots.some((root) => root && isInside(cwd, root))) {
    return 'org'
  }
  const key = remoteKey(remotes.get(agent.paneId) ?? '')
  const orgKeys = projects.map(({ remoteUrl }) => remoteKey(remoteUrl ?? ''))
  if (key && orgKeys.includes(key)) {
    return 'org'
  }
  const foreignRemote =
    key !== null && !orgKeys.some((orgKey) => orgKey && maybeSameRemote(key, orgKey))
  const known = projects.length > 0
  // Ticket numbers repeat across orgs, so a remote that is certainly another org's outranks them.
  if (known && foreignRemote && !orgKeys.includes(null)) {
    return 'other'
  }
  if (ticketId && ticketIds.has(ticketId)) {
    return 'org'
  }
  const repos = projects.filter(({ repo }) => repo)
  // Folder projects are only ever worked on in place; a repo's worktrees can be anywhere.
  const outside =
    repos.length === 0 ? cwd !== null : foreignRemote && repos.every(({ remoteUrl }) => remoteUrl)
  return known && outside ? 'other' : 'unassigned'
}

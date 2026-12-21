import { isAbsolute } from 'node:path'
import { runProcess } from '@orca/process-host'
import type { HostAgent } from '../bridge/host-contract'
import { remoteKey, type OrgProject } from './worker-org'
import { parseWorkerName } from './worker-list'

const TTL_MS = 60_000
const TIMEOUT_MS = 5_000

export type RemoteReaderOptions = { run?: typeof runProcess; now?: () => number }

function ttlCache<T>(now: () => number): (key: string, load: () => Promise<T>) => Promise<T> {
  const cache = new Map<string, { at: number; value: Promise<T> }>()
  return (key, load) => {
    for (const [stale, { at }] of cache) {
      if (now() - at >= TTL_MS) {
        cache.delete(stale)
      }
    }
    const hit = cache.get(key)
    if (hit) {
      return hit.value
    }
    const value = load()
    cache.set(key, { at: now(), value })
    return value
  }
}

/** Reads git remotes for the worker list; answers are kept for a minute, as panels poll. */
export function createRemoteReader({ run = runProcess, now = Date.now }: RemoteReaderOptions = {}) {
  const folders = ttlCache<string | null>(now)
  const repoMaps = ttlCache<ReadonlyMap<string, string>>(now)

  async function readOrigin(folder: string): Promise<string | null> {
    try {
      const result = await run({
        program: 'git',
        // The configured URL: an insteadOf rewrite must not hide which repository it is.
        args: ['-C', folder, 'config', '--get', 'remote.origin.url'],
        timeoutMs: TIMEOUT_MS
      })
      return result.code === 0 && !result.timedOut ? result.stdout.trim() || null : null
    } catch {
      return null
    }
  }

  const origin = async (folder: string): Promise<string | null> =>
    isAbsolute(folder) ? folders(folder, () => readOrigin(folder)) : null

  return {
    /** Remote URL by pane id, for seat-named workers whose folder has one. */
    async agents(
      agents: readonly HostAgent[],
      repoRemotes: () => Promise<ReadonlyMap<string, string>>
    ): Promise<ReadonlyMap<string, string>> {
      const found = await Promise.all(
        agents
          .filter((agent) => agent.name && parseWorkerName(agent.name))
          .map(async ({ paneId, seatId, cwd, host }) => {
            // Why: the same path on this machine may be another repository, so git only runs for local panes.
            if (host && host !== 'local') {
              const repos = await repoMaps('repos', () =>
                repoRemotes().catch(() => new Map<string, string>())
              )
              return [paneId, repos.get(seatId.split('::')[0]) ?? null] as const
            }
            return [paneId, cwd ? await origin(cwd) : null] as const
          })
      )
      return new Map(found.flatMap(([paneId, url]) => (url ? [[paneId, url] as const] : [])))
    },
    /** The Engine's projects with the remote behind each repo. */
    projects: (projects: readonly Pick<OrgProject, 'repo' | 'folder'>[]): Promise<OrgProject[]> =>
      Promise.all(
        projects.map(async ({ repo, folder }) => ({
          repo,
          folder,
          remoteUrl: repo && (remoteKey(repo) ? repo : await origin(repo))
        }))
      )
  }
}

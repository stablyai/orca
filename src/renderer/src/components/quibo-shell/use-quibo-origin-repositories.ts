import { useCallback, useEffect, useEffectEvent, useState } from 'react'
import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../shared/repository/repo-types'
import { knownOriginRepository, readOriginRepository } from './quibo-origin-repository'

const readKey = (repo: Repo): string =>
  JSON.stringify([getRepoExecutionHostId(repo), repo.id, repo.gitRemoteIdentity?.canonicalKey])

/** Each checkout's own `origin`: undefined while it is read, null when it has none on GitHub. */
export function useQuiboOriginRepositories(repos: readonly Repo[]): {
  originOf: (repo: Repo) => string | null | undefined
  refresh: () => void
} {
  const [origins, setOrigins] = useState<Readonly<Record<string, string | null>>>({})
  const [refreshes, setRefreshes] = useState(0)
  const unknown = repos.filter((repo) => !knownOriginRepository(repo))
  const wanted = JSON.stringify(unknown.map(readKey))
  const read = useEffectEvent(() => {
    for (const repo of unknown) {
      void readOriginRepository(repo).then((origin) =>
        setOrigins((last) => ({ ...last, [readKey(repo)]: origin }))
      )
    }
  })
  useEffect(() => read(), [wanted, refreshes])
  return {
    originOf: useCallback(
      (repo) => knownOriginRepository(repo) ?? origins[readKey(repo)],
      [origins]
    ),
    refresh: useCallback(() => setRefreshes((count) => count + 1), [])
  }
}

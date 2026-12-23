import { useCallback, useEffect, useEffectEvent, useState } from 'react'
import type { QuiboGithubRepositoryFacts } from '../../../../shared/quibo/github-repository-facts'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { appGithubRepository, getAppGithubFacts } from './quibo-github-facts-client'
import type { QuiboApp } from './quibo-org-apps'
import { useQuiboOriginRepositories } from './use-quibo-origin-repositories'

/** `not-github` and `loading` are of the app; the rest is GitHub's answer. */
export type QuiboAppGithubFacts =
  | QuiboGithubRepositoryFacts
  | { status: 'loading' }
  | { status: 'not-github' }

/** GitHub's facts of the listed apps, read when the list opens and when the person asks again. */
export function useQuiboAppGithubFacts(
  apps: readonly QuiboApp[],
  target: RuntimeClientTarget,
  /** The list is on screen. */
  enabled: boolean
): { factsOf: (app: QuiboApp) => QuiboAppGithubFacts; loading: boolean; refresh: () => void } {
  const [byRepository, setByRepository] = useState<
    Readonly<Record<string, QuiboGithubRepositoryFacts | undefined>>
  >({})
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set())
  const { originOf, refresh: refreshOrigins } = useQuiboOriginRepositories(
    apps.flatMap(({ repo }) => repo ?? [])
  )
  /** Undefined while the app's checkout is asked. */
  const repositoryOf = (app: QuiboApp): string | null | undefined => {
    const origin = app.repo ? originOf(app.repo) : null
    return origin === undefined ? undefined : appGithubRepository(app, origin)
  }
  const wanted = [...new Set(apps.flatMap((app) => repositoryOf(app) ?? []))].join(' ')

  const read = useEffectEvent((repositories: readonly string[]) => {
    setPending((last) => new Set([...last, ...repositories]))
    for (const repository of repositories) {
      const app = apps.find((entry) => repositoryOf(entry) === repository)
      if (app) {
        void getAppGithubFacts(app, repository, target).then((facts) => {
          setByRepository((last) => ({ ...last, [repository]: facts }))
          setPending((last) => new Set([...last].filter((entry) => entry !== repository)))
        })
      }
    }
  })
  const [refreshes, setRefreshes] = useState(0)
  useEffect(() => {
    if (enabled && wanted) {
      read(wanted.split(' '))
    }
  }, [enabled, wanted, refreshes])

  return {
    factsOf: (app) => {
      const repository = repositoryOf(app)
      return repository === null
        ? { status: 'not-github' }
        : (repository && byRepository[repository]) || { status: 'loading' }
    },
    loading: pending.size > 0,
    refresh: useCallback(() => {
      refreshOrigins()
      setRefreshes((count) => count + 1)
    }, [refreshOrigins])
  }
}

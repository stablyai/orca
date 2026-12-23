import { useCallback, useEffect, useEffectEvent, useState } from 'react'
import type { QuiboGithubRepositoryFacts } from '../../../../shared/quibo/github-repository-facts'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { appGithubRepository, getAppGithubFacts } from './quibo-github-facts-client'
import type { QuiboApp } from './quibo-org-apps'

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
  const wanted = [...new Set(apps.flatMap((app) => appGithubRepository(app) ?? []))].join(' ')

  const read = useEffectEvent((repositories: readonly string[]) => {
    setPending((last) => new Set([...last, ...repositories]))
    for (const repository of repositories) {
      const app = apps.find((entry) => appGithubRepository(entry) === repository)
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
      const repository = appGithubRepository(app)
      return repository
        ? (byRepository[repository] ?? { status: 'loading' })
        : { status: 'not-github' }
    },
    loading: pending.size > 0,
    refresh: useCallback(() => setRefreshes((count) => count + 1), [])
  }
}

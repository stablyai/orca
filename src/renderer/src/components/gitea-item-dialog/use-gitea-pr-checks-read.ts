import { useCallback, useRef, useState } from 'react'
import { toast } from 'sonner'
import { giteaApiFor } from '@/runtime/repository-gitea/gitea-owner-api'
import { translate } from '@/i18n/i18n'
import type { GiteaIssueScope } from '@/store/slices/gitea/gitea'
import type { GiteaPRCheck } from '#shared/gitea/gitea-types'
import { scoped } from './gitea-pr-request-scope'

/** The checks of one head commit; only the newest read may land. */
export function useGiteaPrChecksRead(scope: GiteaIssueScope | null) {
  const readRef = useRef(0)
  // null until the checks read settles, so an empty list means "none reported", not "still loading".
  const [checks, setChecks] = useState<GiteaPRCheck[] | null>(null)

  const resetChecks = useCallback((): void => {
    readRef.current += 1
    setChecks(null)
  }, [])

  const loadChecks = useCallback(
    (headSha: string | undefined): void => {
      readRef.current += 1
      const readId = readRef.current
      if (!scope || !headSha) {
        setChecks([])
        return
      }
      setChecks(null)
      void giteaApiFor(scope)
        .prChecks(scoped(scope, { headSha }))
        .then((result) => {
          if (readId === readRef.current) {
            setChecks(result)
          }
        })
        .catch(() => {
          // Why: keep checks state consistent and surface the failure.
          if (readId === readRef.current) {
            setChecks([])
            toast.error(
              translate(
                'auto.components.GiteaPullRequestWorkspace.c2d3e4f5a6',
                'Failed to load PR checks.'
              )
            )
          }
        })
    },
    [scope]
  )

  return { checks, loadChecks, resetChecks }
}

import { useCallback, useEffect, useState } from 'react'
import { claimHomeSparePage, takeAppPage } from '../page-document/home-spare-page'
import { mintShellSessionId } from '../session/shell-session-id'

/** The document drawing `pathname`: one already loading, or a new one. `renew` starts another in its place. */
export function useAppPageSession(
  directory: string,
  pathname: string
): { sessionId: string | null; renew: () => void } {
  // Null for the instant it takes to learn whether this page is already loading.
  const [sessionId, setSessionId] = useState<string | null>(null)
  useEffect(() => {
    let stale = false
    void takeAppPage(directory, pathname)
      .then((loading) => loading ?? claimHomeSparePage(directory))
      .then((loading) => {
        if (!stale) {
          setSessionId((held) => held ?? loading ?? mintShellSessionId())
        }
      })
    return () => {
      stale = true
    }
  }, [directory, pathname])
  const renew = useCallback(() => setSessionId(mintShellSessionId()), [])
  return { sessionId, renew }
}

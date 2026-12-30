import { useCallback } from 'react'
import { HOST_SESSION_ROUTE } from '../../navigation/host-stack-navigation'
import { useOpenHostStackRoute } from '../../navigation/use-open-host-stack-route'

const SESSION_HREF = /^\/h\/([^/?]+)\/session\/([^/?]+)\??(.*)$/

/** Opens a session on its computer's list, inside that list's page when it is already up. */
export function useOpenSessionHref(): (href: string) => void {
  const open = useOpenHostStackRoute(true)
  return useCallback(
    (href) => {
      const [, host, worktree, query] = SESSION_HREF.exec(href) ?? []
      if (host && worktree) {
        const hostId = decodeURIComponent(host)
        open(hostId, {
          name: HOST_SESSION_ROUTE,
          params: {
            ...Object.fromEntries(new URLSearchParams(query)),
            hostId,
            worktreeId: decodeURIComponent(worktree)
          }
        })
      }
    },
    [open]
  )
}

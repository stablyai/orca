import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect } from 'react'
import { parseExecutionHostId } from '#shared/execution-host/execution-host'
import { useRouteShown } from '../../navigation/route-shown'
import { workspaceRouteHref } from '../../navigation/workspace-execution-host'
import { restoreRoute } from '../../query/first-paint-query-keys'
import type {
  WorkspaceListItem,
  Worktree
} from '../../worktree/workspace-list/workspace-list-types'
import type { HostScreenController } from '../use-host-screen-controller'

// The page keeps 8 unpacked chats: these leave room for the one on screen beside the list and its neighbours.
const KEPT_ROWS = 6
// Unpacking a long chat blocks the page, so each waits its turn.
const SETTLE_MS = 300

/** The session a row opens, on the server that runs it. */
const sessionHref = (hostId: string, { hostId: owner, worktreeId }: Worktree): string =>
  workspaceRouteHref(
    `/h/${encodeURIComponent(hostId)}/session/${encodeURIComponent(worktreeId)}`,
    parseExecutionHostId(owner)?.kind === 'runtime' ? owner : undefined
  )

/**
 * Has the phone's own copy of a workspace's tabs and chat unpacked before it is tapped: the first rows' once the list
 * rests, and any row's as a finger stays on it, which is what this returns. It asks the computer nothing.
 */
export function useSessionReadAhead(
  { hidden, hostId }: HostScreenController,
  sections: readonly { readonly data: readonly WorkspaceListItem[] }[]
): (row: Worktree) => void {
  const queryClient = useQueryClient()
  const isShown = useRouteShown() && !hidden
  const first: string[] = []
  for (const { data } of isShown ? sections : []) {
    for (const { row } of data.slice(0, KEPT_ROWS - first.length)) {
      first.push(sessionHref(hostId, row))
    }
  }
  const hrefs = first.join('\n')
  const restore = useCallback(
    (href: string) => restoreRoute(queryClient, hostId, href).catch(() => {}),
    [hostId, queryClient]
  )
  useEffect(() => {
    if (!hrefs) {
      return
    }
    let isOver = false
    void (async () => {
      for (const href of hrefs.split('\n')) {
        await new Promise((resolve) => setTimeout(resolve, SETTLE_MS))
        if (isOver) {
          return
        }
        await restore(href)
      }
    })()
    return () => {
      isOver = true
    }
  }, [hrefs, restore])
  return useCallback((row: Worktree) => void restore(sessionHref(hostId, row)), [hostId, restore])
}

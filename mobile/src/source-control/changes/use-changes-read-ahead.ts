import { useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
import { useRouteShown } from '../../navigation/route-shown'
import { useWorkspaceExecutionHost } from '../../navigation/workspace-execution-host'
import { readCommitsAhead } from '../history/use-mobile-git-history-pages'
import type { MobileDiffFileTarget } from '../panel/use-mobile-source-control-openers'
import type { MobileSourceControlState } from '../use-mobile-source-control-state'

const REST_MS = 600
const BETWEEN_READS_MS = 150
const FILES_AHEAD = 3
// Past these, a tree of big files is left alone.
const FILES_LOOKED_AT = 12

/** While Changes rests, reads its first commits and, one after another, the diffs of its first small files. */
export function useChangesReadAhead({
  hostId,
  worktreeId,
  head,
  state,
  onScreen
}: {
  hostId: string
  worktreeId: string
  head: string | null
  state: MobileSourceControlState
  onScreen: boolean
}): void {
  const queryClient = useQueryClient()
  const exec = useWorkspaceExecutionHost() ?? 'local'
  const isShown = useRouteShown()
  const { baseReview, branchEntries, busyAction, client, connState, readDiffAhead, status } = state
  const isResting = onScreen && isShown && busyAction === null && connState === 'connected'
  const checkout = status?.branch || (head ?? '')
  // By content, so only a status or compare that moved the files starts again.
  const files = JSON.stringify(
    [
      ...state.sections.flatMap(({ data }) => data),
      ...branchEntries.map((entry) => ({ ...entry, area: 'branch' as const }))
    ]
      .slice(0, FILES_LOOKED_AT)
      .flatMap(({ path, area, canOpen, added, removed }) =>
        canOpen && area ? [[path, area, added, removed]] : []
      )
  )
  useEffect(() => {
    if (!isResting || !client) {
      return
    }
    let isOver = false
    const rest = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
    const readDiffs = async () => {
      let left = FILES_AHEAD
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: written from these same fields just above.
      for (const [filePath, area] of JSON.parse(files) as [string, FileArea][]) {
        const diff =
          isOver || left === 0 ? null : readDiffAhead({ kind: 'changes', filePath, area })
        if (diff) {
          left -= 1
          await diff
          await rest(BETWEEN_READS_MS)
        }
      }
    }
    const timer = setTimeout(() => {
      const place = { hostId, client, target: { exec, worktree: worktreeId }, review: baseReview }
      // The opened screen reads again and says what failed.
      readCommitsAhead(queryClient, place, { checkout, head }).catch(() => {})
      readDiffs().catch(() => {})
    }, REST_MS)
    return () => {
      isOver = true
      clearTimeout(timer)
    }
  }, [
    baseReview,
    checkout,
    client,
    exec,
    files,
    head,
    hostId,
    isResting,
    queryClient,
    readDiffAhead,
    worktreeId
  ])
}

type FileArea = Extract<MobileDiffFileTarget, { kind: 'changes' }>['area']

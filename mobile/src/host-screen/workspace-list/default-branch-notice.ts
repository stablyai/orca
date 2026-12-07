import { useEffect, useMemo, useState } from 'react'
import type { MobileViewState } from '../../worktree/workspace-list/workspace-view-settings'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'

/** How long "Showing main" stays once main is back in the list. */
export const DEFAULT_BRANCH_SHOWN_MS = 4_000

type NoticePhase =
  | { kind: 'notice' }
  | { kind: 'shown'; branch: string | null }
  | { kind: 'reopened' }
  | { kind: 'answered' }

/** What the row under the host header says: the hidden branch, or the confirmation after Show. */
export type DefaultBranchNotice = {
  kind: 'hidden' | 'shown'
  /** The one name every hidden row shares, or null for the generic copy. */
  branch: string | null
  show: () => void
  undo: () => void
  dismiss: () => void
}

const NO_ROWS: readonly Worktree[] = []

function sharedBranchName(rows: readonly Worktree[]): string | null {
  let shared: string | null = null
  for (const row of rows) {
    const name = row.branch.replace(/^refs\/heads\//, '').trim()
    if (!name || (shared !== null && shared !== name)) {
      return null
    }
    shared = name
  }
  return shared
}

/**
 * The phone's copy of the desktop's one-time default-branch notice: it shows only while the
 * list's own filters hide a default branch, the host is connected and the notice is unseen.
 */
export function useDefaultBranchNotice(args: {
  connected: boolean
  view: Pick<MobileViewState, 'filters' | 'defaultBranchNoticeSeen'>
  hiddenDefaultBranchRows: () => readonly Worktree[]
  setHidden: (hidden: boolean) => void
  markSeen: () => void
}): DefaultBranchNotice | null {
  const { connected, view, hiddenDefaultBranchRows, setHidden, markSeen } = args
  const [phase, setPhase] = useState<NoticePhase>({ kind: 'notice' })
  const hide = view.filters.hideDefaultBranchWorkspace
  const seen = view.defaultBranchNoticeSeen
  const eligible =
    connected &&
    hide &&
    seen !== null &&
    (phase.kind === 'reopened' || (phase.kind === 'notice' && !seen))
  const hiddenRows = useMemo(
    () => (eligible ? hiddenDefaultBranchRows() : NO_ROWS),
    [eligible, hiddenDefaultBranchRows]
  )
  const branch = sharedBranchName(hiddenRows)
  const shown = phase.kind === 'shown' && !hide ? phase : null

  useEffect(() => {
    if (!shown) {
      return undefined
    }
    const timer = setTimeout(() => setPhase({ kind: 'answered' }), DEFAULT_BRANCH_SHOWN_MS)
    return () => clearTimeout(timer)
  }, [shown])

  return useMemo((): DefaultBranchNotice | null => {
    if (!shown && hiddenRows.length === 0) {
      return null
    }
    return {
      kind: shown ? 'shown' : 'hidden',
      branch: shown ? shown.branch : branch,
      show: () => {
        setPhase({ kind: 'shown', branch })
        setHidden(false)
        markSeen()
      },
      undo: () => {
        setPhase({ kind: 'reopened' })
        setHidden(true)
      },
      dismiss: () => {
        setPhase({ kind: 'answered' })
        markSeen()
      }
    }
  }, [shown, hiddenRows, branch, setHidden, markSeen])
}

import { useEffect, useMemo, useRef, useState } from 'react'
import { AccessibilityInfo } from 'react-native'
import type { ToastContent } from '../../components/feedback/toast-content'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { spacing } from '../../theme/mobile-theme'
import type { MobileViewState } from '../../worktree/workspace-list/workspace-view-settings'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'

/** How long "Showing main" stays once main is back in the list. */
export const DEFAULT_BRANCH_SHOWN_MS = 4_000
// The toast's 44 pt line and its gap above the bottom bar, so the last row scrolls clear of it.
const TOAST_CLEARANCE = spacing.lg + 44

type NoticePhase =
  | { kind: 'notice' }
  | { kind: 'shown'; branch: string | null }
  | { kind: 'reopened' }
  | { kind: 'answered' }

const NO_ROWS: readonly Worktree[] = []

/** The one name every hidden row shares, or null for the generic copy. */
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
 * The phone's copy of the desktop's one-time default-branch notice, as a toast above the bottom
 * bar: it shows only while the list's own filters hide a default branch and the notice is unseen.
 */
export function useDefaultBranchNotice(args: {
  connected: boolean
  view: Pick<MobileViewState, 'filters' | 'defaultBranchNoticeSeen'>
  hiddenDefaultBranchRows: () => readonly Worktree[]
  setHidden: (hidden: boolean) => void
  markSeen: () => void
}): { toast: ToastContent | null; listClearance: number } {
  const t = useMobileTranslation()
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

  const toast = useMemo((): ToastContent | null => {
    if (shown) {
      return {
        message: shown.branch
          ? t('hostScreen.defaultBranchNotice.showing', 'Showing {{branch}}', {
              branch: shown.branch
            })
          : t('hostScreen.defaultBranchNotice.showingDefault', 'Showing default branch'),
        name: shown.branch,
        action: {
          label: t('hostScreen.defaultBranchNotice.undo', 'Undo'),
          onPress: () => {
            setPhase({ kind: 'reopened' })
            setHidden(true)
          }
        },
        dismiss: null
      }
    }
    if (hiddenRows.length === 0) {
      return null
    }
    return {
      message: branch
        ? t('hostScreen.defaultBranchNotice.hidden', '{{branch}} hidden', { branch })
        : t('hostScreen.defaultBranchNotice.hiddenDefault', 'Default branch hidden'),
      name: branch,
      action: {
        label: t('hostScreen.defaultBranchNotice.show', 'Show'),
        onPress: () => {
          setPhase({ kind: 'shown', branch })
          setHidden(false)
          markSeen()
        }
      },
      dismiss: {
        label: t('hostScreen.defaultBranchNotice.dismiss', 'Dismiss'),
        onPress: () => {
          setPhase({ kind: 'answered' })
          markSeen()
        }
      }
    }
  }, [shown, hiddenRows, branch, t, setHidden, markSeen])

  // Announced once per message: the toast has no focus of its own.
  const announced = useRef<string | null>(null)
  const announcement = toast ? `${toast.message}. ${toast.action?.label ?? ''}` : null
  useEffect(() => {
    if (announcement && announcement !== announced.current) {
      AccessibilityInfo.announceForAccessibility(announcement)
    }
    announced.current = announcement
  }, [announcement])

  return { toast, listClearance: toast ? TOAST_CLEARANCE : 0 }
}

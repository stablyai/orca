import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useMountedRef } from '@/hooks/useMountedRef'
import {
  GENERAL_WORKSPACE_CLEANUP_RULE_KEYS,
  getDefaultWorkspaceCleanupRules,
  type WorkspaceCleanupRules
} from '../../../../../shared/workspace-cleanup/workspace-cleanup-policy'
import type {
  WorkspaceCleanupPreview,
  WorkspaceCleanupPreviewRow
} from '../../../../../shared/workspace-cleanup/workspace-cleanup-run'
import { newRemovals, summarizeMatches } from './workspace-cleanup-preview-matches'
import { setWorkspaceCleanupRuleEnabled } from './workspace-cleanup-rule-keys'

const PREVIEW_DEBOUNCE_MS = 300
export const EMPTY_SETUP_PREVIEW_ROWS: WorkspaceCleanupPreviewRow[] = []

type PendingSlots = {
  all: (() => Promise<void>) | null
  staged: (() => Promise<void>) | null
}

function drainCoalescedSlots(
  inFlight: { current: boolean },
  pending: { current: PendingSlots }
): void {
  if (inFlight.current) {
    return
  }
  inFlight.current = true
  void (async () => {
    try {
      while (pending.current.all || pending.current.staged) {
        const key: keyof PendingSlots = pending.current.all ? 'all' : 'staged'
        const run = pending.current[key]
        pending.current[key] = null
        await run?.()
      }
    } finally {
      inFlight.current = false
    }
  })()
}

function enableAllGeneralRules(base: WorkspaceCleanupRules): WorkspaceCleanupRules {
  return GENERAL_WORKSPACE_CLEANUP_RULE_KEYS.reduce(
    (rules, key) => setWorkspaceCleanupRuleEnabled(rules, key, true),
    base
  )
}

/** Preloads per-rule matches on dialog open and coalesces staged preview checks to bounded slots. */
export function useWorkspaceCleanupSetupPreviews({
  current,
  next,
  checkingRequired,
  previewRules
}: {
  current: WorkspaceCleanupRules
  next: WorkspaceCleanupRules
  checkingRequired: boolean
  previewRules: (rules: WorkspaceCleanupRules) => Promise<WorkspaceCleanupPreview>
}) {
  const mountedRef = useMountedRef()
  const [retry, setRetry] = useState({ all: 0, staged: 0 })
  const [allPreview, setAllPreview] = useState<{
    key: string
    preview: WorkspaceCleanupPreview | null
    failed: boolean
  }>({ key: '', preview: null, failed: false })
  const [stagedState, setStagedState] = useState<{
    key: string
    proposed: WorkspaceCleanupPreview | null
    rows: WorkspaceCleanupPreviewRow[] | null
  } | null>(null)
  const baselineCacheRef = useRef<{ key: string; preview: WorkspaceCleanupPreview } | null>(null)
  const nextKey = JSON.stringify(next)

  const loadBaseline = useCallback(
    async (rules: WorkspaceCleanupRules): Promise<WorkspaceCleanupPreview> => {
      const key = JSON.stringify(rules)
      if (baselineCacheRef.current?.key === key) {
        return baselineCacheRef.current.preview
      }
      const preview = await previewRules(rules)
      baselineCacheRef.current = { key, preview }
      return preview
    },
    [previewRules]
  )

  const inFlightRef = useRef(false)
  const pendingRef = useRef<PendingSlots>({ all: null, staged: null })
  const schedule = useCallback((slot: keyof PendingSlots, task: () => Promise<void>): void => {
    pendingRef.current[slot] = task
    drainCoalescedSlots(inFlightRef, pendingRef)
  }, [])

  const { afterDays: inactiveAfterDays, action: inactiveAction } = next.inactive
  const { afterDays: unchangedAfterDays } = next.unchanged
  const { keepWhen, botWorkspaces } = next
  const botEnabled = botWorkspaces.enabled
  // Only re-fetch all-rules matches when non-switch rule options change, never on switch toggles.
  const allRules = useMemo(
    () =>
      enableAllGeneralRules({
        ...getDefaultWorkspaceCleanupRules(),
        inactive: { enabled: true, afterDays: inactiveAfterDays, action: inactiveAction },
        unchanged: { enabled: true, afterDays: unchangedAfterDays },
        keepWhen,
        botWorkspaces: { enabled: botEnabled }
      }),
    [botEnabled, inactiveAction, inactiveAfterDays, keepWhen, unchangedAfterDays]
  )
  const allRulesKey = `${JSON.stringify(allRules)}:${retry.all}`
  useEffect(() => {
    let live = true
    schedule('all', async () => {
      if (!live) {
        return
      }
      try {
        const preview = await previewRules(allRules)
        if (live && mountedRef.current) {
          setAllPreview({ key: allRulesKey, preview, failed: false })
        }
      } catch {
        if (live && mountedRef.current) {
          setAllPreview({ key: allRulesKey, preview: null, failed: true })
        }
      }
    })
    return () => {
      live = false
    }
  }, [allRules, allRulesKey, mountedRef, previewRules, schedule])

  const stagedKey = `${nextKey}:${retry.staged}`
  useEffect(() => {
    if (!checkingRequired) {
      return
    }
    let live = true
    const timer = window.setTimeout(() => {
      schedule('staged', async () => {
        if (!live) {
          return
        }
        try {
          const [proposed, baseline] = await Promise.all([
            previewRules(next),
            loadBaseline(current)
          ])
          if (live && mountedRef.current) {
            setStagedState({ key: stagedKey, proposed, rows: newRemovals(proposed, baseline) })
          }
        } catch {
          if (live && mountedRef.current) {
            setStagedState({ key: stagedKey, proposed: null, rows: null })
          }
        }
      })
    }, PREVIEW_DEBOUNCE_MS)
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [checkingRequired, current, loadBaseline, mountedRef, next, previewRules, schedule, stagedKey])

  const allLoading = allPreview.key !== allRulesKey
  const allFailed = !allLoading && allPreview.failed
  const stagedMatches = stagedState?.key === stagedKey ? stagedState : null
  const stagedRows = checkingRequired ? stagedMatches?.rows : EMPTY_SETUP_PREVIEW_ROWS

  const stagedProposed = stagedMatches?.proposed
  const byRule = useMemo(() => {
    const base = summarizeMatches(allPreview.preview) ?? {}
    const staged = stagedProposed ? summarizeMatches(stagedProposed) : undefined
    if (!staged) {
      return base
    }
    const merged = { ...base }
    for (const key of GENERAL_WORKSPACE_CLEANUP_RULE_KEYS) {
      if (next[key].enabled && staged[key]) {
        merged[key] = staged[key]
      }
    }
    return merged
  }, [allPreview.preview, next, stagedProposed])

  return {
    allLoading,
    allFailed,
    byRule,
    stagedRows,
    checkingFooter: checkingRequired && stagedRows === undefined,
    retryAll: () => setRetry((r) => ({ ...r, all: r.all + 1 })),
    retryStaged: () => setRetry((r) => ({ ...r, staged: r.staged + 1 })),
    setStagedResult: (
      rules: WorkspaceCleanupRules,
      proposed: WorkspaceCleanupPreview,
      rows: WorkspaceCleanupPreviewRow[]
    ) => setStagedState({ key: `${JSON.stringify(rules)}:${retry.staged}`, proposed, rows })
  }
}

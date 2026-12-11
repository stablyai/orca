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

type PendingSlots = { all: (() => Promise<void>) | null; staged: (() => Promise<void>) | null }
type AllPreviewState = { key: string; preview: WorkspaceCleanupPreview | null; failed: boolean }
type StagedState = {
  key: string
  proposed: WorkspaceCleanupPreview | null
  rows: WorkspaceCleanupPreviewRow[] | null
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
  const [allPreview, setAllPreview] = useState<AllPreviewState>({
    key: '',
    preview: null,
    failed: false
  })
  const [stagedState, setStagedState] = useState<StagedState | null>(null)
  const baselineCacheRef = useRef<{ key: string; preview: WorkspaceCleanupPreview } | null>(null)
  const inFlightRef = useRef(false)
  const pendingRef = useRef<PendingSlots>({ all: null, staged: null })
  const schedule = useCallback((slot: keyof PendingSlots, task: () => Promise<void>): void => {
    pendingRef.current[slot] = task
    if (inFlightRef.current) {
      return
    }
    inFlightRef.current = true
    void (async () => {
      try {
        while (pendingRef.current.all || pendingRef.current.staged) {
          const key: keyof PendingSlots = pendingRef.current.all ? 'all' : 'staged'
          const run = pendingRef.current[key]
          pendingRef.current[key] = null
          await run?.()
        }
      } finally {
        inFlightRef.current = false
      }
    })()
  }, [])

  const { inactive, unchanged, keepWhen, botWorkspaces } = next
  // Only re-fetch all-rules matches when non-switch rule options change, never on switch toggles.
  const allRules = useMemo(
    () =>
      GENERAL_WORKSPACE_CLEANUP_RULE_KEYS.reduce(
        (rules, key) => setWorkspaceCleanupRuleEnabled(rules, key, true),
        {
          ...getDefaultWorkspaceCleanupRules(),
          inactive: { enabled: true, afterDays: inactive.afterDays, action: inactive.action },
          unchanged: { enabled: true, afterDays: unchanged.afterDays },
          keepWhen,
          botWorkspaces: { enabled: botWorkspaces.enabled }
        }
      ),
    [botWorkspaces.enabled, inactive.action, inactive.afterDays, keepWhen, unchanged.afterDays]
  )
  const allRulesKey = `${JSON.stringify(allRules)}:${retry.all}`
  useEffect(() => {
    let live = true
    schedule('all', async () => {
      if (!live) {
        return
      }
      const preview = await previewRules(allRules).catch(() => null)
      if (live && mountedRef.current) {
        setAllPreview({ key: allRulesKey, preview, failed: preview === null })
      }
    })
    return () => {
      live = false
    }
  }, [allRules, allRulesKey, mountedRef, previewRules, schedule])

  const stagedKey = `${JSON.stringify(next)}:${retry.staged}`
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
        const baseKey = JSON.stringify(current)
        const basePromise =
          baselineCacheRef.current?.key === baseKey
            ? Promise.resolve(baselineCacheRef.current.preview)
            : previewRules(current).then((preview) => {
                baselineCacheRef.current = { key: baseKey, preview }
                return preview
              })
        const pair = await Promise.all([previewRules(next), basePromise]).catch(() => null)
        if (live && mountedRef.current) {
          setStagedState(
            pair
              ? { key: stagedKey, proposed: pair[0], rows: newRemovals(pair[0], pair[1]) }
              : { key: stagedKey, proposed: null, rows: null }
          )
        }
      })
    }, PREVIEW_DEBOUNCE_MS)
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [checkingRequired, current, mountedRef, next, previewRules, schedule, stagedKey])

  const allLoading = allPreview.key !== allRulesKey
  const allFailed = !allLoading && allPreview.failed
  const stagedMatches = stagedState?.key === stagedKey ? stagedState : null
  const stagedRows = checkingRequired ? stagedMatches?.rows : EMPTY_SETUP_PREVIEW_ROWS
  const stagedProposed = stagedMatches?.proposed
  const byRule = useMemo(() => {
    const base = summarizeMatches(allPreview.preview) ?? {}
    const staged = stagedProposed ? summarizeMatches(stagedProposed) : undefined
    return staged
      ? {
          ...base,
          ...Object.fromEntries(
            GENERAL_WORKSPACE_CLEANUP_RULE_KEYS.flatMap((key) =>
              next[key].enabled && staged[key] ? [[key, staged[key]]] : []
            )
          )
        }
      : base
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

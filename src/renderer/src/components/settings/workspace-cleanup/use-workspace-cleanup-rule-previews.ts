import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import { useEffect, useRef, useState } from 'react'
import { useMountedRef } from '@/hooks/useMountedRef'
import { hasRuntimeRpcErrorCode } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-error-code'
import type { WorkspaceCleanupRules } from '../../../../../shared/workspace-cleanup/workspace-cleanup-policy'
import type { WorkspaceCleanupPreview } from '../../../../../shared/workspace-cleanup/workspace-cleanup-run'
import { newRemovals } from './workspace-cleanup-preview-matches'
import {
  setWorkspaceCleanupRuleEnabled,
  type WorkspaceCleanupRuleKey as RuleKey
} from './workspace-cleanup-rule-keys'
import type { WorkspaceCleanupRuleMatches } from './workspace-cleanup-rule-rows'

type RulePreviewEntry =
  | { state: 'loading' | 'error' }
  | { state: 'ready'; matches: WorkspaceCleanupRuleMatches; version: number }

export type WorkspaceCleanupRulePreviewController = {
  entries: Partial<Record<RuleKey, RulePreviewEntry>>
  onPreview: (key: RuleKey) => void
}

/** True when an older host rejects `repoOverride` or lacks `workspaceCleanup.preview`. */
export const isRepoOverrideUnsupportedError = (error: unknown): boolean =>
  hasRuntimeRpcErrorCode(error, 'invalid_argument') || isMethodMissing(error, HOSTS_BEFORE.v1_4_259)

/** Runs on-demand read-only diffs for disabled cleanup rules without mutating saved rules. */
export function useWorkspaceCleanupRulePreviews(args: {
  scopeKey: string
  rules: WorkspaceCleanupRules | null
  busy: boolean
  runPreview: (hypotheticalRules: WorkspaceCleanupRules) => Promise<WorkspaceCleanupPreview>
  onUnsupported?: () => void
}): WorkspaceCleanupRulePreviewController {
  const { scopeKey, rules, busy, runPreview, onUnsupported } = args
  const contextKey = rules ? `${scopeKey}:${JSON.stringify(rules)}` : ''
  type Entries = WorkspaceCleanupRulePreviewController['entries']
  const [state, setState] = useState<{ contextKey: string; entries: Entries }>({
    contextKey,
    entries: {}
  })
  if (state.contextKey !== contextKey) {
    setState({ contextKey, entries: {} })
  }
  const mountedRef = useMountedRef()
  const seqRef = useRef(0)
  const activeRef = useRef<Partial<Record<RuleKey, number>>>({})

  useEffect(() => {
    activeRef.current = {}
  }, [contextKey])

  const onPreview = (key: RuleKey): void => {
    if (!rules || busy || rules[key].enabled) {
      return
    }
    const seq = ++seqRef.current
    activeRef.current[key] = seq
    const live = () => mountedRef.current && activeRef.current[key] === seq
    const patch = (entry?: RulePreviewEntry): void => {
      if (live()) {
        setState((prev) =>
          prev.contextKey === contextKey
            ? { contextKey, entries: { ...prev.entries, [key]: entry } }
            : prev
        )
      }
    }
    patch({ state: 'loading' })
    void Promise.all([
      runPreview(setWorkspaceCleanupRuleEnabled(rules, key, true)),
      runPreview(rules)
    ]).then(
      ([next, baseline]) => {
        const rows = newRemovals(next, baseline)
        patch({
          state: 'ready',
          matches: { rows, sizeBytes: rows.reduce((sum, r) => sum + (r.sizeBytes ?? 0), 0) },
          version: seq
        })
      },
      (error: unknown) => {
        const unsupported = Boolean(onUnsupported && isRepoOverrideUnsupportedError(error))
        if (unsupported && live()) {
          onUnsupported?.()
        }
        patch(unsupported ? undefined : { state: 'error' })
      }
    )
  }

  return { entries: state.contextKey === contextKey ? state.entries : {}, onPreview }
}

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

export type WorkspaceCleanupRulePreviewEntry =
  | { state: 'loading' }
  | { state: 'error' }
  | { state: 'ready'; matches: WorkspaceCleanupRuleMatches; version: number }

export type WorkspaceCleanupRulePreviewController = {
  entries: Partial<Record<RuleKey, WorkspaceCleanupRulePreviewEntry>>
  onPreview: (key: RuleKey) => void
}

/** True when an older host rejects `repoOverride` or lacks `workspaceCleanup.preview`. */
export const isRepoOverrideUnsupportedError = (error: unknown): boolean =>
  hasRuntimeRpcErrorCode(error, 'invalid_argument') ||
  hasRuntimeRpcErrorCode(error, 'method_not_found')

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
  const [state, setState] = useState<{
    contextKey: string
    entries: WorkspaceCleanupRulePreviewController['entries']
  }>({ contextKey, entries: {} })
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
    const patch = (entry?: WorkspaceCleanupRulePreviewEntry): void => {
      if (mountedRef.current && activeRef.current[key] === seq) {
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
        const sizeBytes = rows.reduce((sum, row) => sum + (row.sizeBytes ?? 0), 0)
        patch({ state: 'ready', matches: { rows, sizeBytes }, version: seq })
      },
      (error: unknown) => {
        if (!mountedRef.current || activeRef.current[key] !== seq) {
          return
        }
        if (onUnsupported && isRepoOverrideUnsupportedError(error)) {
          onUnsupported()
          patch(undefined)
        } else {
          patch({ state: 'error' })
        }
      }
    )
  }

  return { entries: state.contextKey === contextKey ? state.entries : {}, onPreview }
}

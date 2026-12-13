// Test/e2e oracle guarding runUnifiedTabBaselineUpdate against absorbing non-host-label tab edits.

import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import {
  diffJsonValues,
  MAX_LAYOUT_CACHE_ORACLE_WORKSPACES
} from '../../../../../shared/workspace-layout/layout-cache-oracle-diff'
import {
  failRendererLayoutCacheOracle,
  isRendererLayoutCacheOracleEnabled
} from '../../../runtime/workspace-layout/testing/renderer-open-files-oracle-harness'

/** Verify a baseline-advancing unified-tab update only mutated `label` on `agent-session` tabs. */
export function verifyUnifiedTabBaselineUpdateOracle(
  before: Record<string, Tab[]>,
  after: Record<string, Tab[]>
): void {
  if (
    (import.meta.env.MODE !== 'e2e' && import.meta.env.MODE !== 'test') ||
    !isRendererLayoutCacheOracleEnabled() ||
    before === after
  ) {
    return
  }
  const beforeKeys = Object.keys(before)
  const afterKeys = Object.keys(after)
  if (beforeKeys.length > MAX_LAYOUT_CACHE_ORACLE_WORKSPACES) {
    return
  }
  const diffs: string[] = []
  const allKeys = new Set([...beforeKeys, ...afterKeys])
  for (const worktreeId of allKeys) {
    const prevTabs = before[worktreeId]
    const nextTabs = after[worktreeId]
    if (prevTabs === nextTabs) {
      continue
    }
    if (!prevTabs || !nextTabs || prevTabs.length !== nextTabs.length) {
      diffs.push(
        `unifiedTabs[${worktreeId}]: tab list shape changed (${prevTabs?.length ?? 'missing'} -> ${nextTabs?.length ?? 'missing'})`
      )
      continue
    }
    for (let i = 0; i < prevTabs.length; i += 1) {
      const prevTab = prevTabs[i]!
      const nextTab = nextTabs[i]!
      if (prevTab === nextTab) {
        continue
      }
      if (prevTab.contentType !== 'agent-session' || nextTab.contentType !== 'agent-session') {
        diffs.push(
          `unifiedTabs[${worktreeId}][${i}]: non-chat tab mutated (${prevTab.contentType} -> ${nextTab.contentType})`
        )
        continue
      }
      const allowed = { ...prevTab, label: nextTab.label }
      diffs.push(...diffJsonValues(`unifiedTabs[${worktreeId}][${i}]`, nextTab, allowed))
    }
  }
  if (diffs.length > 0) {
    failRendererLayoutCacheOracle(
      'renderer-unified-tab-baseline-update',
      `workspaces=${allKeys.size}`,
      diffs
    )
  }
}

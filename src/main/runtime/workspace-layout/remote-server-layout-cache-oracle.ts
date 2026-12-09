// Pure oracle helpers for RemoteServerLayoutCache (tree-shaken in production).

import {
  diffJsonValues,
  formatOracleMismatch,
  LayoutCacheOracleError
} from '../../../shared/workspace-layout/layout-cache-oracle-diff'
import { serverLayoutForDesktop } from '../../../shared/workspace-layout/published-layout/server-layout-ids'
import { workspaceLayoutFromPublished } from '../../../shared/workspace-layout/published-layout/workspace-layout-from-published'
import type { PublishedWorkspaceLayout } from '../../../shared/workspace-layout/published-layout/workspace-layout-published'
import {
  applyWorkspaceLayoutRecordChange,
  indexPublishedLayout
} from '../../../shared/workspace-layout/published-layout/workspace-layout-records'
import type { WorkspaceLayoutChangeFrame } from '../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import type { DesktopTranslatedLayout, RemoteServerLayoutCache } from './remote-server-layout-cache'

/** Top-level oracle helper (tree-shaken in production) verifying incremental indexed cache against fresh recompute. */
export function verifyRemoteCacheIndexes(
  cache: RemoteServerLayoutCache,
  keys: Iterable<string>
): void {
  for (const key of keys) {
    const layout = cache.get(key)
    const expected = layout ? indexPublishedLayout(layout) : undefined
    const actual = cache.indexedFor(key)
    const diffs = diffJsonValues(`indexed[${key}]`, actual, expected)
    if (diffs.length > 0) {
      throw new LayoutCacheOracleError(
        formatOracleMismatch('RemoteServerLayoutCache.indexed', key, diffs)
      )
    }
  }
}

/** Top-level oracle helper (tree-shaken in production) verifying cached desktop translation against fresh recompute. */
export function verifyRemoteDesktopTranslation(
  cache: RemoteServerLayoutCache,
  key: string,
  actual: DesktopTranslatedLayout
): void {
  const raw = cache.get(key)
  if (!raw) {
    throw new LayoutCacheOracleError(
      formatOracleMismatch('RemoteServerLayoutCache.desktop', key, ['missing raw layout'])
    )
  }
  const expectedPublished = serverLayoutForDesktop(
    raw,
    cache.environmentId,
    () => null,
    () => false,
    true
  )
  const expected: DesktopTranslatedLayout = {
    published: expectedPublished,
    layout: workspaceLayoutFromPublished(expectedPublished)
  }
  const diffs = diffJsonValues(`desktop[${key}]`, actual, expected)
  if (diffs.length > 0) {
    throw new LayoutCacheOracleError(
      formatOracleMismatch('RemoteServerLayoutCache.desktop', key, diffs)
    )
  }
}

/** Top-level full-recompute oracle for RemoteServerLayoutCache: replays snapshot + frames from scratch and asserts exact match. */
export function verifyRemoteServerLayoutCacheOracle(
  cache: RemoteServerLayoutCache,
  frames: readonly WorkspaceLayoutChangeFrame[]
): void {
  const expected = new Map<string, PublishedWorkspaceLayout>()
  for (const frame of frames) {
    if (frame.type === 'snapshot') {
      expected.clear()
      for (const { key, layout } of frame.workspaces) {
        expected.set(key, layout)
      }
    } else if (frame.type === 'workspace') {
      expected.set(frame.key, frame.layout)
    } else if (frame.type === 'removed') {
      expected.delete(frame.key)
    } else {
      for (const change of frame.workspaces) {
        if (change.change === 'removed') {
          expected.delete(change.key)
        } else if (change.change === 'layout') {
          expected.set(change.key, change.layout)
        } else {
          const applied = applyWorkspaceLayoutRecordChange(expected.get(change.key), change)
          if (applied) {
            expected.set(change.key, applied)
          }
        }
      }
    }
  }
  const actualObj = Object.fromEntries(cache.snapshot().map(({ key, layout }) => [key, layout]))
  const expectedObj = Object.fromEntries(expected.entries())
  const diffs = diffJsonValues('workspaces', actualObj, expectedObj)
  if (diffs.length > 0) {
    throw new LayoutCacheOracleError(
      formatOracleMismatch('RemoteServerLayoutCache', cache.environmentId, diffs)
    )
  }
}

// Differential oracle helpers comparing narrowed/sliced window-view merges against full-partition loads.

import type { ExecutionHostId } from '../../shared/execution-host/execution-host'
import {
  unkeptViewRecordEntries,
  withWindowViewRecord,
  type WindowViewRecord
} from '../../shared/workspace-layout/persistence/window-view-record'
import { loadWorkspaceLayoutWithoutReport } from '../../shared/workspace-layout/persistence/workspace-layout-load'
import type { WorkspaceLayoutLoadContext } from '../../shared/workspace-layout/persistence/workspace-layout-load-types'
import {
  patchStoredSession,
  type TouchedSessionRecords
} from '../../shared/workspace-layout/persistence/workspace-layout-record-patch'
import { saveWorkspaceLayout } from '../../shared/workspace-layout/persistence/workspace-layout-save'
import type { WorkspaceLayoutModel } from '../../shared/workspace-layout/workspace-layout-model'
import type { WorkspaceSessionState } from '../../shared/workspace-session/workspace-session-state-types'
import { isMainLayoutCacheOracleEnabled } from '../runtime/terminal/surface/layout-cache-oracle-gate'
import {
  shouldCheckSlicedSession,
  verifySlicedWindowViewMerge
} from './terminal-topology/pane-admission/sliced-command-load-oracle'
import { MAX_SLICED_WORKSPACES } from '../../shared/workspace-layout/persistence/workspace-layout-session-refs-cache'

export function verifySlicedViewRecordMergeOracle(args: {
  partition: ExecutionHostId
  stored: WorkspaceSessionState
  saved: WorkspaceSessionState
  record: WindowViewRecord
  context: WorkspaceLayoutLoadContext
  tiedSize: number
  actualSession: WorkspaceSessionState
  actualTouched: TouchedSessionRecords | undefined
  withVisitedRowOwners: (
    layout: WorkspaceLayoutModel,
    visited: Readonly<Record<string, number>> | undefined
  ) => WorkspaceLayoutModel
}): void {
  if (
    !(import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') ||
    !isMainLayoutCacheOracleEnabled() ||
    !(
      shouldCheckSlicedSession(args.stored) ||
      args.tiedSize > MAX_SLICED_WORKSPACES ||
      args.record.workspaces.length > MAX_SLICED_WORKSPACES
    )
  ) {
    return
  }
  const fullLoaded = loadWorkspaceLayoutWithoutReport(args.partition, args.stored, args.context)
  const fullJoined = saveWorkspaceLayout({
    ...withWindowViewRecord(fullLoaded, args.record, args.saved),
    layout: args.withVisitedRowOwners(fullLoaded.layout, args.saved.lastVisitedAtByWorktreeId)
  })
  const fullTouched: TouchedSessionRecords | undefined = args.actualTouched ? new Map() : undefined
  const fullSession = patchStoredSession(
    args.stored,
    saveWorkspaceLayout(fullLoaded),
    fullJoined,
    fullTouched
  )
  verifySlicedWindowViewMerge(
    `host=${args.partition} workspaces=[${args.record.workspaces.join(',')}]`,
    { session: args.actualSession, touched: args.actualTouched },
    { session: fullSession, touched: fullTouched }
  )
}

type MergeResult = { session: WorkspaceSessionState; kept?: WindowViewRecord }

function normalizeUnkept(
  value: Record<string, string[]> | undefined
): Record<string, string[]> | undefined {
  if (!value || Object.keys(value).length === 0) {
    return undefined
  }
  return Object.fromEntries(
    Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => [k, [...v].sort()])
  )
}

export function verifyNarrowedViewSaveOracle(args: {
  partition: ExecutionHostId
  record: WindowViewRecord
  narrowed: WindowViewRecord
  actualSession: WorkspaceSessionState
  actualTouched: TouchedSessionRecords
  runFull: (fullTouched: TouchedSessionRecords) => MergeResult
}): void {
  if (
    !(import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') ||
    !isMainLayoutCacheOracleEnabled()
  ) {
    return
  }
  const fullTouched: TouchedSessionRecords = new Map()
  const fullWritten = args.runFull(fullTouched)
  verifySlicedWindowViewMerge(
    `narrowed-save host=${args.partition} workspaces=${args.narrowed.workspaces.length}/${args.record.workspaces.length}`,
    { session: args.actualSession, touched: args.actualTouched },
    { session: fullWritten.session, touched: fullTouched }
  )
}

export function verifyNarrowedViewPatchOracle(args: {
  partition: ExecutionHostId
  record: WindowViewRecord
  narrowed: WindowViewRecord
  actualSession: WorkspaceSessionState
  actualTouched: TouchedSessionRecords
  actualUnkept: Record<string, string[]> | undefined
  runFull: (fullTouched: TouchedSessionRecords) => MergeResult
}): void {
  if (
    !(import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') ||
    !isMainLayoutCacheOracleEnabled()
  ) {
    return
  }
  const fullTouched: TouchedSessionRecords = new Map()
  const fullWritten = args.runFull(fullTouched)
  verifySlicedWindowViewMerge(
    `narrowed-patch host=${args.partition} workspaces=${args.narrowed.workspaces.length}/${args.record.workspaces.length}`,
    { session: args.actualSession, touched: args.actualTouched },
    { session: fullWritten.session, touched: fullTouched }
  )
  const fullUnkept = fullWritten.kept
    ? unkeptViewRecordEntries(args.record, fullWritten.kept)
    : undefined
  const normActual = normalizeUnkept(args.actualUnkept)
  const normExpected = normalizeUnkept(fullUnkept)
  if (JSON.stringify(normActual) !== JSON.stringify(normExpected)) {
    throw new Error(
      `[layout-cache-oracle] narrowed-patch unkept mismatch host=${args.partition}: actual=${JSON.stringify(normActual)} expected=${JSON.stringify(normExpected)}`
    )
  }
}

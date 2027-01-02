import { replaceRecordEntries } from '@/store/record-transitions/keyed-record-transitions'
import {
  parseRemoteRuntimePtyId,
  toRemoteRuntimePtyId
} from '#shared/remote-runtime/remote-runtime-pty-id'
import type { TerminalLayoutSnapshot } from '#shared/workspace-layout/terminal-tab-types'
import type { AppState } from '../../types'

type PtyKeyedRecords = Pick<
  AppState,
  | 'terminalLayoutsByTabId'
  | 'suppressedPtyExitIds'
  | 'pendingPaneAccountRestarts'
  | 'codexRestartNoticeByPtyId'
  | 'migrationUnsupportedByPtyId'
>

/** The handle `ptyId` takes over from: the one the caller names, else the tab's own id from before ids named their server. */
export function findReplacedPtyId(
  boundPtyIds: readonly string[],
  ptyId: string,
  namedPtyId: string | undefined
): string | null {
  const remote = parseRemoteRuntimePtyId(ptyId)
  const legacyPtyId = remote?.environmentId ? toRemoteRuntimePtyId(remote.handle) : null
  if (namedPtyId !== undefined && namedPtyId !== ptyId) {
    return namedPtyId
  }
  return legacyPtyId && boundPtyIds.includes(legacyPtyId) ? legacyPtyId : null
}

/** Moves what the store keeps per handle from the replaced handle to `ptyId`; untouched records keep their reference. */
export function carryPtyRecords(
  s: PtyKeyedRecords,
  tabId: string,
  ptyId: string,
  replacedPtyId: string | null,
  keepsSuppressedExit: boolean
): PtyKeyedRecords {
  const suppressedPtyExitIds = settleSuppressedExit(
    s.suppressedPtyExitIds,
    ptyId,
    replacedPtyId,
    keepsSuppressedExit
  )
  if (!replacedPtyId) {
    return {
      terminalLayoutsByTabId: s.terminalLayoutsByTabId,
      suppressedPtyExitIds,
      pendingPaneAccountRestarts: s.pendingPaneAccountRestarts,
      codexRestartNoticeByPtyId: s.codexRestartNoticeByPtyId,
      migrationUnsupportedByPtyId: s.migrationUnsupportedByPtyId
    }
  }
  const reboundLayout = rebindLayoutPanes(s.terminalLayoutsByTabId[tabId], replacedPtyId, ptyId)
  return {
    terminalLayoutsByTabId: reboundLayout
      ? replaceRecordEntries<TerminalLayoutSnapshot>(s.terminalLayoutsByTabId, [
          [tabId, reboundLayout]
        ])
      : s.terminalLayoutsByTabId,
    suppressedPtyExitIds,
    pendingPaneAccountRestarts: moveEntry(
      s.pendingPaneAccountRestarts,
      replacedPtyId,
      ptyId,
      (moved) => moved
    ),
    codexRestartNoticeByPtyId: moveEntry(
      s.codexRestartNoticeByPtyId,
      replacedPtyId,
      ptyId,
      (moved, existing) => existing ?? moved
    ),
    migrationUnsupportedByPtyId: moveEntry(
      s.migrationUnsupportedByPtyId,
      replacedPtyId,
      ptyId,
      (moved, existing) => existing ?? { ...moved, ptyId }
    )
  }
}

function moveEntry<V>(
  record: Record<string, V>,
  from: string,
  to: string,
  resolve: (moved: V, existing: V | undefined) => V
): Record<string, V> {
  if (!(from in record)) {
    return record
  }
  const next = { ...record, [to]: resolve(record[from], record[to]) }
  delete next[from]
  return next
}

/** Binding a handle ends the wait for its old exit, except across a named rotation. */
function settleSuppressedExit(
  suppressed: AppState['suppressedPtyExitIds'],
  ptyId: string,
  replacedPtyId: string | null,
  keepsSuppressedExit: boolean
): AppState['suppressedPtyExitIds'] {
  const handles = replacedPtyId ? [ptyId, replacedPtyId] : [ptyId]
  // Keep identity on a plain reattach so subscribers don't re-render for an unchanged map.
  if (!handles.some((handle) => handle in suppressed)) {
    return suppressed
  }
  const next = { ...suppressed }
  for (const handle of handles) {
    delete next[handle]
  }
  if (keepsSuppressedExit && handles.some((handle) => suppressed[handle])) {
    // Why: handle rotation keeps the same terminal lifecycle; an intentional exit racing the rotation must stay suppressed once.
    next[ptyId] = true
  }
  return next
}

/** The layout with its panes on the new handle, or null when none showed the old one. */
function rebindLayoutPanes(
  layout: TerminalLayoutSnapshot | undefined,
  from: string,
  to: string
): TerminalLayoutSnapshot | null {
  if (!layout?.ptyIdsByLeafId) {
    return null
  }
  let rebound = false
  const ptyIdsByLeafId = Object.fromEntries(
    Object.entries(layout.ptyIdsByLeafId).map(([leafId, ptyId]) => {
      rebound ||= ptyId === from
      return [leafId, ptyId === from ? to : ptyId]
    })
  )
  return rebound ? { ...layout, ptyIdsByLeafId } : null
}

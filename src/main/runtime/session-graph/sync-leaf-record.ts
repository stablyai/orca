import type { RuntimeSyncedLeaf } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  EMPTY_TAIL_LINE_RING,
  EMPTY_TRANSCRIPT_LINE_RING
} from '../terminal/output/tail/terminal-line-ring'
import type {
  RuntimeLeafRecord,
  RuntimePtyWorktreeRecord
} from '../terminal/records/runtime-terminal-state-records'

export type SyncLeafRecordInput = {
  leaf: RuntimeSyncedLeaf
  existing: RuntimeLeafRecord | undefined
  existingPty: RuntimePtyWorktreeRecord | undefined
  ptyId: string | null
  ptyGeneration: number
  connected: boolean
  writable: boolean
  graphSyncedAt: number
}

export function buildSyncedLeafRecord(input: SyncLeafRecordInput): RuntimeLeafRecord {
  const { leaf, existing, existingPty, ptyId, ptyGeneration, connected, writable, graphSyncedAt } =
    input
  const tailSource = existing?.ptyId === ptyId ? existing : existingPty
  const usePtyOscTitle =
    existingPty !== undefined &&
    (existingPty.lastOscTitleAt ?? -1) > (tailSource?.lastOscTitleAt ?? -1)
  const lastOscTitle = usePtyOscTitle
    ? existingPty.lastOscTitle
    : (tailSource?.lastOscTitle ?? null)
  const lastOscTitleAt = usePtyOscTitle
    ? existingPty.lastOscTitleAt
    : (tailSource?.lastOscTitleAt ?? null)
  const samePty = existing?.ptyId === ptyId
  const hasTrackedOscTitle = lastOscTitle !== null && lastOscTitleAt !== null
  // Renderer-owned clears (`syncRuntimeGraph: true`) carry a bumped revision so they outrank stale OSC titles; ordinary relayed titles stay older than main's tracked OSC title.
  const isRendererOwnedTitleWrite =
    leaf.paneTitleAuthoritativeRevision !== undefined &&
    (!samePty || existing.paneTitleAuthoritativeRevision !== leaf.paneTitleAuthoritativeRevision)

  let paneTitleUpdatedAt: number | null
  if (isRendererOwnedTitleWrite) {
    paneTitleUpdatedAt = graphSyncedAt
  } else if (samePty && existing.paneTitle === leaf.paneTitle) {
    paneTitleUpdatedAt = existing.paneTitleUpdatedAt
  } else if (hasTrackedOscTitle) {
    paneTitleUpdatedAt = lastOscTitleAt - 1
  } else {
    paneTitleUpdatedAt = graphSyncedAt
  }

  return {
    ...leaf,
    ptyId,
    ptyGeneration,
    connected,
    writable,
    lastOutputAt: tailSource?.lastOutputAt ?? null,
    lastExitCode: tailSource?.lastExitCode ?? null,
    lastExitCause: tailSource?.lastExitCause ?? null,
    tailBuffer: tailSource?.tailBuffer ?? EMPTY_TAIL_LINE_RING,
    tailTranscriptBuffer: tailSource?.tailTranscriptBuffer ?? EMPTY_TRANSCRIPT_LINE_RING,
    tailTranscriptChars: tailSource?.tailTranscriptChars ?? 0,
    tailPartialLine: tailSource?.tailPartialLine ?? '',
    tailPendingAnsi: tailSource?.tailPendingAnsi ?? '',
    tailRedrawCursor: tailSource?.tailRedrawCursor ?? null,
    tailTruncated: tailSource?.tailTruncated ?? false,
    tailLinesTotal: tailSource?.tailLinesTotal ?? 0,
    tailCutLineNumbers: tailSource?.tailCutLineNumbers ?? [],
    tailPartialLineCutRanges: tailSource?.tailPartialLineCutRanges ?? [],
    tailPreview: tailSource ? tailSource.tailPreview : '',
    waitBlockedAt: tailSource?.waitBlockedAt ?? null,
    lastAgentStatus: tailSource?.lastAgentStatus ?? null,
    lastAgentStatusObservedLive: tailSource?.lastAgentStatusObservedLive ?? false,
    lastOscTitle,
    lastOscTitleAt,
    paneTitleUpdatedAt
  }
}

/** True when mounted/parked pane membership or PTY binding changed enough to move orchestration pane keys. */
export function haveOrchestrationRelevantLeavesChanged(
  previous: ReadonlyMap<string, RuntimeLeafRecord>,
  next: ReadonlyMap<string, RuntimeLeafRecord>
): boolean {
  if (previous.size !== next.size) {
    return true
  }
  for (const [key, leaf] of next) {
    const prev = previous.get(key)
    if (
      !prev ||
      prev.ptyId !== leaf.ptyId ||
      prev.ptyGeneration !== leaf.ptyGeneration ||
      prev.connected !== leaf.connected ||
      prev.writable !== leaf.writable ||
      prev.worktreeId !== leaf.worktreeId
    ) {
      return true
    }
  }
  return false
}

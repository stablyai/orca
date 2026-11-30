import type { RuntimeSyncedLeaf } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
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
  // Main's tracked OSC title is authoritative; ignore graph-relayed paneTitle once lastOscTitle exists so a stale batched title cannot outrank it.
  const trackedOscAuthoritative = lastOscTitle !== null && lastOscTitleAt !== null

  return {
    ...leaf,
    paneTitle: trackedOscAuthoritative ? null : leaf.paneTitle,
    ptyId,
    ptyGeneration,
    connected,
    writable,
    lastOutputAt: tailSource?.lastOutputAt ?? null,
    lastExitCode: tailSource?.lastExitCode ?? null,
    lastExitCause: tailSource?.lastExitCause ?? null,
    tailBuffer: tailSource?.tailBuffer ?? [],
    tailTranscriptBuffer: tailSource?.tailTranscriptBuffer ?? [],
    tailTranscriptChars: tailSource?.tailTranscriptChars ?? 0,
    tailPartialLine: tailSource?.tailPartialLine ?? '',
    tailPendingAnsi: tailSource?.tailPendingAnsi ?? '',
    tailRedrawCursor: tailSource?.tailRedrawCursor ?? null,
    tailTruncated: tailSource?.tailTruncated ?? false,
    tailLinesTotal: tailSource?.tailLinesTotal ?? 0,
    preview: tailSource?.preview ?? '',
    waitBlockedAt: tailSource?.waitBlockedAt ?? null,
    lastAgentStatus: tailSource?.lastAgentStatus ?? null,
    lastAgentStatusObservedLive: tailSource?.lastAgentStatusObservedLive ?? false,
    lastOscTitle,
    lastOscTitleAt,
    paneTitleUpdatedAt: trackedOscAuthoritative
      ? null
      : existing?.ptyId === ptyId && existing.paneTitle === leaf.paneTitle
        ? existing.paneTitleUpdatedAt
        : graphSyncedAt
  }
}

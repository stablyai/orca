import type { RuntimeSyncedLeaf } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type {
  RuntimeLeafRecord,
  RuntimePtyWorktreeRecord
} from '../terminal/records/runtime-terminal-state-records'

export function buildSyncedRuntimeLeafRecord(args: {
  leaf: RuntimeSyncedLeaf
  existing: RuntimeLeafRecord | undefined
  existingPty: RuntimePtyWorktreeRecord | undefined
  ptyId: string | null
  ptyGeneration: number
  connected: boolean
  graphReady: boolean
  graphSyncedAt: number
}): RuntimeLeafRecord {
  const {
    leaf,
    existing,
    existingPty,
    ptyId,
    ptyGeneration,
    connected,
    graphReady,
    graphSyncedAt
  } = args
  const tailSource = existing?.ptyId === ptyId ? existing : existingPty
  return {
    ...leaf,
    ptyId,
    ptyGeneration,
    connected,
    writable: graphReady && connected,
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
    lastOscTitle: tailSource?.lastOscTitle ?? null,
    lastOscTitleAt: tailSource?.lastOscTitleAt ?? null,
    paneTitleUpdatedAt:
      existing?.ptyId === ptyId && existing.paneTitle === leaf.paneTitle
        ? existing.paneTitleUpdatedAt
        : graphSyncedAt
  }
}

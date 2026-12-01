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
    paneTitleUpdatedAt
  }
}

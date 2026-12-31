import { EMPTY_TAIL_LINE_RING, EMPTY_TRANSCRIPT_LINE_RING } from '../output/tail/terminal-line-ring'
import { readTerminalTailPreview } from '../output/tail/terminal-tail-state'
import type {
  RuntimeLeafRecord,
  RuntimePtyWorktreeRecord
} from '../records/runtime-terminal-state-records'

/** Clears what the replaced process showed, so its successor under the same id starts unread. */
export function clearObservedPtyState(pty: RuntimePtyWorktreeRecord): void {
  pty.lastOscTitle = null
  pty.lastOscTitleAt = null
  pty.lastOscTitleEpochMs = null
  pty.titleDisplayClear = null
  pty.lastAgentStatus = null
  // A stale first-party `working` would keep tui-idle unresolved for the replacement.
  pty.lastExplicitAgentStatus = null
  // The seed a same-id restore applies must not inherit the prior process's live authority.
  pty.lastAgentStatusObservedLive = false
  pty.screenIdleAgent = null
  pty.lastAgentStatusStartedAtEpochMs = null
  pty.lastAgentStatusWorkingStartedAtEpochMs = null
  pty.lastAgentStatusEndedTurn = false
  pty.lastAgentStatusRichInvalidatedAtEpochMs = Date.now()
  pty.providerGenerationResetAtEpochMs = pty.lastAgentStatusRichInvalidatedAtEpochMs
  pty.managementTitle = null
  pty.managementTitleAt = null
  pty.waitBlockedAt = null
  pty.tailWaitState = undefined
  pty.commandPaint = undefined
}

export function clearObservedLeafState(leaf: RuntimeLeafRecord): void {
  leaf.lastOscTitle = null
  leaf.lastOscTitleAt = null
  leaf.lastAgentStatus = null
  leaf.lastAgentStatusObservedLive = false
  leaf.waitBlockedAt = null
  leaf.tailWaitState = undefined
}

/** Frees a disconnected record's transcript; the record stays readable for its status and exit. */
export function releasePtyTranscript(pty: RuntimePtyWorktreeRecord): void {
  // Read before the tail rings it is built from are released.
  const keptPreview = readTerminalTailPreview(pty)
  pty.releasedLinesTotal = Math.max(pty.releasedLinesTotal ?? 0, pty.tailLinesTotal)
  pty.tailBuffer = EMPTY_TAIL_LINE_RING
  pty.tailTranscriptBuffer = EMPTY_TRANSCRIPT_LINE_RING
  pty.tailTranscriptChars = 0
  pty.tailPartialLine = ''
  pty.tailPendingAnsi = ''
  pty.tailRedrawCursor = null
  pty.tailTruncated = false
  pty.tailLinesTotal = 0
  pty.tailPreview = keptPreview
  pty.waitBlockedAt = null
  // Empty tails invalidate cached wait scans before resumed output.
  pty.tailWaitState = undefined
}

/** Frees an exited leaf's tail rings so they cannot keep a released PTY transcript alive across graph syncs. */
export function releaseLeafTranscript(leaf: RuntimeLeafRecord): void {
  const keptPreview = readTerminalTailPreview(leaf)
  leaf.tailBuffer = EMPTY_TAIL_LINE_RING
  leaf.tailTranscriptBuffer = EMPTY_TRANSCRIPT_LINE_RING
  leaf.tailTranscriptChars = 0
  leaf.tailPartialLine = ''
  leaf.tailPendingAnsi = ''
  leaf.tailRedrawCursor = null
  leaf.tailTruncated = false
  leaf.tailLinesTotal = 0
  leaf.tailPreview = keptPreview
  leaf.waitBlockedAt = null
  leaf.tailWaitState = undefined
}

import type { RuntimeMobileSessionTerminalTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import { EMPTY_TAIL_LINE_RING, EMPTY_TRANSCRIPT_LINE_RING } from '../output/tail/terminal-line-ring'
import type { RuntimeLeafRecord } from '../records/runtime-terminal-state-records'

/** A saved pane with no process, shaped as the leaf the terminal list reads: no output, no PTY. */
export function savedPaneLeaf(
  worktreeId: string,
  tab: Pick<RuntimeMobileSessionTerminalTab, 'parentTabId' | 'leafId' | 'title' | 'customTitle'>
): RuntimeLeafRecord {
  return {
    tabId: tab.parentTabId,
    worktreeId,
    leafId: tab.leafId,
    paneRuntimeId: -1,
    ptyId: null,
    title: tab.customTitle || tab.title || null,
    ptyGeneration: 0,
    connected: false,
    writable: false,
    lastOutputAt: null,
    lastExitCode: null,
    lastExitCause: null,
    lastAgentStatus: null,
    lastAgentStatusObservedLive: false,
    lastOscTitle: null,
    lastOscTitleAt: null,
    paneTitleUpdatedAt: null,
    tailBuffer: EMPTY_TAIL_LINE_RING,
    tailTranscriptBuffer: EMPTY_TRANSCRIPT_LINE_RING,
    tailTranscriptChars: 0,
    tailPartialLine: '',
    tailPendingAnsi: '',
    tailRedrawCursor: null,
    tailTruncated: false,
    tailLinesTotal: 0,
    tailPreview: '',
    waitBlockedAt: null
  }
}

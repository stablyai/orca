import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { BrowserTabInfo } from '#shared/browser/runtime/runtime-browser-contracts'
import type {
  RuntimeMobileSessionBrowserTab,
  RuntimeMobileSessionClientTab,
  RuntimeMobileSessionTerminalTab,
  RuntimeMobileTerminalTheme
} from '#shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type {
  RuntimeMobileSessionTabGroup,
  RuntimeMobileSessionTabsSnapshot,
  RuntimeSyncedTab
} from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { SessionOptionValue } from '#shared/native-chat/input/native-chat-session-options'
import type { TabGroupLayoutNode } from '#shared/workspace-layout/tab-groups/tab-types'
import type { RuntimeAgentRowSnapshot } from '../../workspaces/process-listing/runtime-hook-agent-row-selection'
import type {
  RuntimeLeafRecord,
  RuntimePtyWorktreeRecord
} from '../../terminal/records/runtime-terminal-state-records'
import type { TitleDisplayClear } from '../../workspaces/process-listing/runtime-worktree-status-projection'

export type RuntimeMobileSessionProjectionHost = {
  withLimitSwitch?(row: AgentStatusEntry): AgentStatusEntry
  getRendererStatus?(paneKey: string): { row: AgentStatusEntry | undefined } | undefined
  tabs: ReadonlyMap<string, RuntimeSyncedTab>
  leaves: ReadonlyMap<string, RuntimeLeafRecord>
  ptysById: ReadonlyMap<string, RuntimePtyWorktreeRecord>
  getPtyAvailability(ptyId: string): boolean | null
  isSessionTitlePublisher(worktreeId: string, surfaceId: string): boolean
  getLiveBrowserTabs(worktreeId: string): Map<string, BrowserTabInfo>
  isRendererOwnedMobileBrowserTab(
    snapshot: RuntimeMobileSessionTabsSnapshot,
    tab: RuntimeMobileSessionBrowserTab
  ): boolean
  getProviderSessionRows(paneKey: string): AgentStatusIpcPayload[] | undefined
  getProviderSessionSnapshot(): AgentStatusIpcPayload[]
  getStatusRows(paneKey: string, terminalHandle: string | null): AgentStatusIpcPayload[]
  getLeafKey(tabId: string, leafId: string): string
  findPty(
    worktreeId: string,
    tab: RuntimeMobileSessionTerminalTab,
    options: { allowWorktreeOnlyMatch?: boolean }
  ): RuntimePtyWorktreeRecord | null
  getRetainedStatus(
    paneKey: string,
    pty: RuntimePtyWorktreeRecord | null,
    tab: RuntimeMobileSessionTerminalTab,
    getRows: (paneKey: string, terminalHandle: string | null) => AgentStatusIpcPayload[]
  ): RuntimeAgentRowSnapshot | null
  getTrackedTitle(ptyId: string | null): string | null
  /** The options Orca launched the PTY's process with, while nobody has typed into it. */
  getUntypedLaunchSessionOptions(
    pty: RuntimePtyWorktreeRecord
  ): Readonly<Record<string, SessionOptionValue>> | undefined
  /** Display-only clear of a PTY's native title; every title/status read here is display. */
  getTitleDisplayClear(ptyId: string | null): TitleDisplayClear | null
  issuePtyHandle(pty: RuntimePtyWorktreeRecord): string
  recordPty(
    ptyId: string,
    worktreeId: string,
    state: Partial<Pick<RuntimePtyWorktreeRecord, 'connected' | 'tabId' | 'paneKey'>>
  ): RuntimePtyWorktreeRecord
  buildPtyStatus(
    pty: RuntimePtyWorktreeRecord | null,
    tab: RuntimeMobileSessionTerminalTab,
    terminalHandle: string | null,
    retained: RuntimeAgentRowSnapshot | null,
    getRows: (paneKey: string) => AgentStatusIpcPayload[]
  ): { agentStatus: AgentStatusEntry } | Record<string, never>
  /** `status` with the question the pane's terminal shows, which its hooks can have wrong. */
  withShownQuestion?(
    paneKey: string,
    status: AgentStatusEntry | undefined
  ): AgentStatusEntry | undefined
  /** The host saw the pane's user end its agent (`refusesPaneResume`'s user-end half). */
  paneResumeRetired?(paneKey: string): boolean
  sanitizeGroups(
    groups: RuntimeMobileSessionTabGroup[] | undefined,
    tabs: RuntimeMobileSessionClientTab[]
  ): RuntimeMobileSessionTabGroup[] | undefined
  pruneGroupLayout(
    layout: TabGroupLayoutNode | null | undefined,
    validGroupIds: ReadonlySet<string>
  ): TabGroupLayoutNode | null
  collectTabIds(tabs: readonly RuntimeMobileSessionClientTab[]): Set<string>
  /** This host's own palette, for a terminal row no window themed. */
  hostTerminalTheme?(): RuntimeMobileTerminalTheme | undefined
}

export type RuntimeMobileSessionProjectionInput = {
  snapshot: RuntimeMobileSessionTabsSnapshot
  tabs: RuntimeMobileSessionClientTab[]
}

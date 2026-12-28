// Main-owned titles use hook status so headless tabs and the first window frame already show them.

import {
  generatedTabTitleForStatus,
  tabHasProtectedTitle
} from '../../../../shared/agent-status/presentation/agent-generated-tab-title-rules'
import { parseExecutionHostId } from '../../../../shared/execution-host/execution-host'
import {
  parseLegacyNumericPaneKey,
  parsePaneKey
} from '../../../../shared/workspace-layout/stable-pane-id'
import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentStatusOrchestrationContext } from '../../../../shared/agent-status/contracts/agent-status-types'
import { isOrcaDispatchPrompt } from '../../../../shared/agent-status/presentation/agent-row-primary-text'
import type { GeneratedTitleTab } from '../../../../shared/agent-status/presentation/agent-generated-tab-title-rules'
import type {
  GeneratedTabTitle,
  LayoutApplyReply,
  RenameTabsCommand
} from '../../../../shared/workspace-layout/workspace-layout-command-types'

/** The terminal tab main holds for a status's pane, by its tab-bar id. */
type GeneratedTitleTarget = {
  workspace: string
  tabId: string
  tab: GeneratedTitleTab
}

export type AgentGeneratedTabTitlesHost = {
  getStore: () => Pick<RuntimeStore, 'getSettings' | 'getWorkspaceSession'> | null
  getTerminalWorktreeIdForPaneKey: (paneKey: string) => string | null
  getWorkspaceSessionHostIdsForTab: (
    worktreeId: string,
    tabId: string
  ) => readonly WorkspaceSessionPartitionId[]
  /** Main's dispatch labels by pane key, which a worker's own status may lack. */
  orchestrationForPaneKey: (paneKey: string) => AgentStatusOrchestrationContext | undefined
  apply: (command: RenameTabsCommand) => Promise<LayoutApplyReply>
}

export class AgentGeneratedTabTitles {
  private pending: AgentStatusIpcPayload[] = []
  private pendingClears: Set<number> | null = null
  private scheduled = false
  private written: Promise<void> = Promise.resolve()

  constructor(private readonly host: AgentGeneratedTabTitlesHost) {}

  /** Derives the generated tab title from the hook status main accepted. */
  noteStatus(row: AgentStatusIpcPayload, sessionCleared = false): void {
    if (row.providerSessionOnly || row.programStatusOnly || (!row.prompt && !sessionCleared)) {
      return
    }
    if (sessionCleared) {
      this.pendingClears ??= new Set()
      this.pendingClears.add(this.pending.length)
    }
    this.pending.push(row)
    if (this.scheduled) {
      return
    }
    this.scheduled = true
    // Why chained: each batch reads the titles the one before it wrote.
    this.written = this.written
      .then(() => this.flush())
      .catch((error) => console.warn('[layout] could not give agent tabs their titles', error))
  }

  private async flush(): Promise<void> {
    this.scheduled = false
    const rows = this.pending
    const clears = this.pendingClears
    this.pending = []
    this.pendingClears = null
    if (this.host.getStore()?.getSettings?.()?.tabAutoGenerateTitle !== true) {
      return
    }
    // Later statuses in the batch must read earlier generated titles, matching window batching.
    const renames = new Map<string, GeneratedTabTitle>()
    let storedBeforeClear: Map<string, string | null> | null = null
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]!
      const clear = clears?.has(i) === true
      const target = this.targetOf(row, clear)
      if (!target) {
        continue
      }
      const key = `${target.workspace}\0${target.tabId}`
      const earlier = renames.get(key)
      const tab = earlier ? { ...target.tab, generatedTitle: earlier.title } : target.tab
      if (clear) {
        if (!tabHasProtectedTitle(tab) && tab.generatedTitle?.trim()) {
          storedBeforeClear ??= new Map()
          if (!storedBeforeClear.has(key)) {
            storedBeforeClear.set(key, target.tab.generatedTitle?.trim() || null)
          }
          renames.set(key, {
            workspace: target.workspace,
            tabId: target.tabId,
            title: null,
            replaceExisting: true
          })
        }
        continue
      }
      const labels =
        (isOrcaDispatchPrompt(row.prompt)
          ? this.host.orchestrationForPaneKey(row.paneKey)
          : undefined) ?? row.orchestration
      const next = generatedTabTitleForStatus({ prompt: row.prompt, orchestration: labels }, tab)
      if (!next) {
        continue
      }
      const replaceExisting = next.replaceExisting || earlier?.replaceExisting === true
      renames.set(key, {
        workspace: target.workspace,
        tabId: target.tabId,
        title: next.title,
        ...(replaceExisting ? { replaceExisting: true } : {})
      })
    }
    if (storedBeforeClear) {
      for (const [key, storedTitle] of storedBeforeClear) {
        if (renames.get(key)?.title === storedTitle) {
          renames.delete(key)
        }
      }
    }
    if (renames.size > 0) {
      // One command: one durable write and one frame for the whole batch.
      await this.host.apply({
        type: 'renameTabs',
        kind: 'generated',
        renames: [...renames.values()]
      })
    }
  }

  private targetOf(row: AgentStatusIpcPayload, checkSplit: boolean): GeneratedTitleTarget | null {
    const tabId =
      parsePaneKey(row.paneKey)?.tabId ?? parseLegacyNumericPaneKey(row.paneKey)?.tabId ?? null
    const worktreeId = row.worktreeId ?? this.host.getTerminalWorktreeIdForPaneKey(row.paneKey)
    if (!tabId || !worktreeId) {
      return null
    }
    // Why: a paired server's tabs are that server's; its own main titles them.
    const hostId = this.host.getWorkspaceSessionHostIdsForTab(worktreeId, tabId)[0]
    if (!hostId || parseExecutionHostId(hostId)?.kind === 'runtime') {
      return null
    }
    const session = this.host.getStore()?.getWorkspaceSession(hostId)
    const tab = session?.tabsByWorktree[worktreeId]?.find((candidate) => candidate.id === tabId)
    if (!tab) {
      return null
    }
    if (checkSplit && session?.terminalLayoutsByTabId?.[tabId]?.root?.type === 'split') {
      return null
    }
    // A legacy tab-bar entry's id can differ from its terminal's, which the pane key names.
    const barId = session?.unifiedTabs?.[worktreeId]?.find(
      (entry) => entry.contentType === 'terminal' && entry.entityId === tabId
    )?.id
    return { workspace: worktreeId, tabId: barId ?? tabId, tab }
  }
}

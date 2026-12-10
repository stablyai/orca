import type { AgentHookServer } from '../agent-hooks/server/agent-hook-server'
import type { AgentListChangeListener } from '../runtime/client/agent-list-verdict-mirror'
import type { AgentListPublication } from '../../shared/agent-status/presentation/agent-list-status'
import type { RuntimeWorktreePsResult } from '../../shared/worktree/catalog/runtime-worktree-contracts'
import {
  buildTrayAgentPanelSnapshot,
  type TrayAgentPanelWorktreeRow
} from '../../shared/tray-agent-panel/tray-agent-panel-model'
import type { TrayAgentPanelSnapshot } from '../../shared/tray-agent-panel/tray-agent-panel-snapshot'

export type TrayAgentPanelRuntime = {
  getWorktreePs(limit?: number): Promise<RuntimeWorktreePsResult>
  readAgentListPublication(): AgentListPublication | null
  onAgentListChanged(listener: AgentListChangeListener): () => void
}

/** Paired Orca servers' rows; followed only while the panel is open. */
export type TrayAgentPanelRemoteSource = {
  start(onChange: () => void): void
  stop(): void
  rows(): readonly TrayAgentPanelWorktreeRow[]
  label(hostId: string): string | undefined
}

export type TrayAgentPanelSourceDeps = {
  runtime: TrayAgentPanelRuntime
  remote?: TrayAgentPanelRemoteSource
  hooks: Pick<AgentHookServer, 'subscribeStatusRowMutations' | 'subscribeStatusFreshness'>
  readCollapsedProjectKeys: () => ReadonlySet<string>
  hostLabel: (hostId: string | null) => string | null
}

// Hook bursts (tool after tool) collapse into one listing. Silent rows are dropped by each listing;
// the panel closes on blur, so it re-lists on every open instead of polling while idle.
const REFRESH_DEBOUNCE_MS = 200

export class TrayAgentPanelSource {
  // The window's verdicts vanish when it closes; the last copy keeps unread finishes listed.
  private unreadPaneKeys: ReadonlySet<string> = new Set()
  private listedPaneKeys: ReadonlySet<string> = new Set()
  private stopTrackingUnread: (() => void) | null = null
  private listener: ((snapshot: TrayAgentPanelSnapshot) => void) | null = null
  private stopWatching: (() => void) | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  private generation = 0

  constructor(private readonly deps: TrayAgentPanelSourceDeps) {}

  /** Tracks unread finishes for the whole launch; cheap, and needed before the panel first opens. */
  start(): void {
    if (this.stopTrackingUnread) {
      return
    }
    this.captureUnread()
    this.stopTrackingUnread = this.deps.runtime.onAgentListChanged(() => {
      this.captureUnread()
      this.schedule()
    })
  }

  /** Streams snapshots while the panel is open; the returned stop is called when it closes. */
  watch(listener: (snapshot: TrayAgentPanelSnapshot) => void): () => void {
    this.stopWatching?.()
    this.listener = listener
    const unsubscribeRows = this.deps.hooks.subscribeStatusRowMutations(() => this.schedule())
    const unsubscribeFreshness = this.deps.hooks.subscribeStatusFreshness(() => this.schedule())
    this.deps.remote?.start(() => this.schedule())
    const stop = (): void => {
      unsubscribeRows()
      unsubscribeFreshness()
      this.deps.remote?.stop()
      this.clearTimer()
      this.listener = null
      this.stopWatching = null
    }
    this.stopWatching = stop
    void this.refresh()
    return stop
  }

  /** Re-list now, e.g. after a project is folded. */
  refreshNow(): void {
    this.clearTimer()
    void this.refresh()
  }

  dispose(): void {
    this.stopWatching?.()
    this.stopTrackingUnread?.()
    this.stopTrackingUnread = null
  }

  private captureUnread(): void {
    const publication = this.deps.runtime.readAgentListPublication()
    if (!publication) {
      return
    }
    const unread = new Set<string>()
    const listed = new Set<string>()
    for (const [paneKey, verdict] of Object.entries(publication.verdicts)) {
      if (verdict.listed) {
        listed.add(paneKey)
        if (verdict.unread) {
          unread.add(paneKey)
        }
      }
    }
    this.unreadPaneKeys = unread
    this.listedPaneKeys = listed
  }

  private schedule(): void {
    if (!this.listener || this.timer) {
      return
    }
    this.timer = setTimeout(() => {
      this.timer = null
      void this.refresh()
    }, REFRESH_DEBOUNCE_MS)
  }

  private clearTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }

  private async refresh(): Promise<void> {
    const listener = this.listener
    if (!listener) {
      return
    }
    // A slower listing must not overwrite a newer one.
    const generation = ++this.generation
    try {
      const { worktrees } = await this.deps.runtime.getWorktreePs()
      if (generation !== this.generation || this.listener !== listener) {
        return
      }
      const remote = this.deps.remote
      listener(
        buildTrayAgentPanelSnapshot({
          worktrees: remote ? [...worktrees, ...remote.rows()] : worktrees,
          unreadPaneKeys: this.unreadPaneKeys,
          listedPaneKeys: this.listedPaneKeys,
          collapsedProjectKeys: this.deps.readCollapsedProjectKeys(),
          hostLabel: (hostId) =>
            (hostId ? remote?.label(hostId) : undefined) ?? this.deps.hostLabel(hostId),
          now: Date.now()
        })
      )
    } catch (error) {
      console.warn('[tray-agent-panel] could not list agents', error)
    }
  }
}

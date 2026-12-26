import type { RuntimeGraphStatus } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { makePaneKey, parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import type { SleptLeafHandles } from '../../../session-graph/slept-leaf-handles'
import type { TerminalIdentitySource } from '../../../terminal/identity/terminal-identity-source'
import { runtimeLeafKey } from '../../../terminal/records/runtime-leaf-record-projection'
import type {
  RuntimeLeafRecord,
  RuntimePtyWorktreeRecord
} from '../../../terminal/records/runtime-terminal-state-records'
import { LeafIdIndex } from './leaf-id-index'
import { mailWakeObligation, type SleptMailRecord } from './mail-wake-obligation'
import type { SleepingMailRecordIndex } from './sleeping-mail-record-index'
import { unmountedSleptLeaf } from './unmounted-slept-leaf'

export type SleptAgentPanesHost = {
  readonly identity: TerminalIdentitySource
  readonly leafHandles: Pick<SleptLeafHandles, 'handleOf'>
  readonly recordIndex: SleepingMailRecordIndex
  /** Loads the saved sleep records on first use. */
  watchRecords(): void
  sleepRecordOf(paneKey: string): SleptMailRecord | null
  getGraphStatus(): RuntimeGraphStatus
  ptyOfPane(paneKey: string): RuntimePtyWorktreeRecord | null
  storedPaneBinding(pane: {
    worktreeId: string
    tabId: string
    leafId: string
  }): string | null | undefined
  continueLineCursors(handle: string, ptyId: string): void
}

/** A slept agent answers by its handle whether or not the window has mounted its tab: an unmounted
 *  pane is found through the handle its saved sleep record names. */
export class SleptAgentPanes {
  private readonly identity: TerminalIdentitySource
  /** Processes the user's own Workspace Sleep stopped, known at the stop, before its records persist. */
  private readonly workspaceSleepPtyIds = new Set<string>()
  private readonly leavesByLeafId = new LeafIdIndex()

  constructor(private readonly host: SleptAgentPanesHost) {
    this.identity = host.identity
  }

  noteWorkspaceSleepStops(ptyIds: Iterable<string>): void {
    for (const ptyId of ptyIds) {
      this.workspaceSleepPtyIds.add(ptyId)
    }
    // Bounded: only the newest stops matter; an older one has long since persisted its manual record.
    for (const ptyId of this.workspaceSleepPtyIds) {
      if (this.workspaceSleepPtyIds.size <= 1024) {
        break
      }
      this.workspaceSleepPtyIds.delete(ptyId)
    }
  }

  /** The mounted leaf with this stable id: the identity's leaf-id candidates when it keeps them, so a
   *  graph replacement builds nothing; otherwise one index per graph map. */
  private findLeafById(leafId: string): RuntimeLeafRecord | undefined {
    return this.leavesByLeafId.find(this.identity.leaves, leafId)
  }

  /** The slept handle when its pane answers as an idle agent; the user's own Workspace Sleep keeps
   *  the name for its resume but leaves the pane disconnected. */
  private leafHandle(leaf: RuntimeLeafRecord): string | null {
    const handle = this.host.leafHandles.handleOf(leaf)
    if (!handle) {
      return null
    }
    const stopped = this.identity.handles.get(handle)?.ptyId
    if (stopped && this.workspaceSleepPtyIds.has(stopped)) {
      return null
    }
    this.host.watchRecords()
    const record = this.host.sleepRecordOf(makePaneKey(leaf.tabId, leaf.leafId))
    return mailWakeObligation(record) === 'manual' ? null : handle
  }

  isSlept(leaf: RuntimeLeafRecord): boolean {
    return this.leafHandle(leaf) !== null
  }

  /** A slept agent's handle and its stopped process, whose kept output stands for the idle agent.
   *  The one lookup every terminal act takes: a pane whose tab the window hasn't mounted answers
   *  through its saved sleep record. */
  find(handle: string): { pty: RuntimePtyWorktreeRecord | null; leaf: RuntimeLeafRecord } | null {
    const record = this.identity.handles.get(handle)
    // A closed window or restart drops the name; the pane its sleep record names takes it back.
    const leaf = record
      ? this.identity.leaves.get(runtimeLeafKey(record.tabId, record.leafId))
      : this.renamedLeaf(handle)
    const current = this.identity.handles.get(handle)
    const pty = (current?.ptyId && this.identity.ptys.get(current.ptyId)) || null
    if (leaf) {
      return this.leafHandle(leaf) === handle ? { pty, leaf } : null
    }
    const unmounted = this.unmountedLeaf(handle)
    return unmounted ? { pty: pty?.connected ? null : pty, leaf: unmounted } : null
  }

  /** The pane an Agent-slept handle names: still on its stopped process, and not under the user's own Sleep. */
  paneForHandle(handle: string): { paneKey: string; worktreeId: string } | null {
    const slept = this.find(handle)
    return slept
      ? {
          paneKey: makePaneKey(slept.leaf.tabId, slept.leaf.leafId),
          worktreeId: slept.leaf.worktreeId
        }
      : null
  }

  /** A slept agent whose tab the window hasn't mounted: after a reload, or while another workspace shows. */
  private unmountedPane(handle: string) {
    // A live terminal's handle (a resumed agent's included) is answered before any sleep record loads.
    if (this.host.getGraphStatus() !== 'ready' || this.wokenPtyId(handle)) {
      return null
    }
    this.host.watchRecords()
    const paneKey = this.host.recordIndex.paneForHandle(handle)
    const record = paneKey ? this.host.recordIndex.records.get(paneKey) : undefined
    const pane = paneKey ? parsePaneKey(paneKey) : null
    // A mounted pane, a moved one included, answers through its own leaf.
    return paneKey &&
      record?.terminalHandle === handle &&
      pane &&
      mailWakeObligation(record) !== 'manual' &&
      !this.findLeafById(pane.leafId)
      ? { paneKey, record, pane }
      : null
  }

  unmountedLeaf(handle: string): RuntimeLeafRecord | null {
    const slept = this.unmountedPane(handle)
    // A process running in the pane is the agent awake, though its tab may not be mounted yet.
    if (!slept || this.host.ptyOfPane(slept.paneKey)?.connected) {
      return null
    }
    return unmountedSleptLeaf(slept.record, slept.pane)
  }

  /** Every slept agent whose tab isn't mounted, for the terminal list: a workspace-scoped list
   *  reads its workspace's sleepers, and a list for named handles reads only those. */
  *listUnmounted(worktreeId?: string, handles?: readonly string[]): Iterable<RuntimeLeafRecord> {
    this.host.watchRecords()
    if (handles) {
      for (const handle of new Set(handles)) {
        const leaf = this.unmountedLeaf(handle)
        if (leaf && (!worktreeId || leaf.worktreeId === worktreeId)) {
          yield leaf
        }
      }
      return
    }
    const records = worktreeId
      ? [...this.host.recordIndex.panesIn(worktreeId)].flatMap(
          (pane) => this.host.recordIndex.records.get(pane) ?? []
        )
      : this.host.recordIndex.records.values()
    for (const record of records) {
      const leaf = record.terminalHandle ? this.unmountedLeaf(record.terminalHandle) : null
      if (leaf) {
        yield leaf
      }
    }
  }

  savedPaneOf(paneKey: string): { handle: string; ptyId: string } | null {
    this.host.watchRecords()
    const record = this.host.recordIndex.records.get(paneKey)
    const pane = parsePaneKey(paneKey)
    const ptyId =
      record?.terminalHandle && pane && mailWakeObligation(record) !== 'manual'
        ? this.host.storedPaneBinding({ worktreeId: record.worktreeId, ...pane })
        : null
    return record?.terminalHandle && ptyId ? { handle: record.terminalHandle, ptyId } : null
  }

  private renamedLeaf(handle: string): RuntimeLeafRecord | undefined {
    if (this.host.getGraphStatus() !== 'ready') {
      return undefined
    }
    this.host.watchRecords()
    const pane = parsePaneKey(this.host.recordIndex.paneForHandle(handle) ?? '')
    const leaf = pane ? this.findLeafById(pane.leafId) : undefined
    return leaf && this.host.leafHandles.handleOf(leaf) === handle ? leaf : undefined
  }

  /** The handle a spawn into this slept pane takes, so its process exports the pane's old name; one
   *  into an unmounted pane takes the name its record saved. */
  handleForSpawn(paneKey: string | null | undefined): string | null {
    const pane = paneKey ? parsePaneKey(paneKey) : null
    const leaf = pane
      ? this.identity.leaves.get(runtimeLeafKey(pane.tabId, pane.leafId))
      : undefined
    return (leaf ? this.host.leafHandles.handleOf(leaf) : null) ?? this.handleForPane(paneKey)
  }

  /** Whether a terminal, even a stopped one, or a slept pane already answers to this handle. */
  isHandleTaken(handle: string): boolean {
    this.host.watchRecords()
    return (
      this.identity.handles.has(handle) ||
      this.identity.firstReversePtyId(handle) !== undefined ||
      this.host.recordIndex.paneForHandle(handle) !== null
    )
  }

  /** A resume under a slept agent's saved name takes it over from the stopped process: its aliases go.
   *  A pane-bound name moves on with its leaf instead (SleptLeafHandles.retain). */
  releaseStoppedName(ptyId: string, handle: string): void {
    const record = this.identity.handles.get(handle)
    const stopped = record?.ptyId ?? this.identity.firstReversePtyId(handle)
    if (
      stopped &&
      stopped !== ptyId &&
      this.identity.ptys.get(stopped)?.connected !== true &&
      !(record && this.identity.leaves.has(runtimeLeafKey(record.tabId, record.leafId))) &&
      this.host.recordIndex.paneForHandle(handle) !== null
    ) {
      this.host.continueLineCursors(handle, ptyId)
      if (this.identity.reverse.get(stopped) === handle) {
        this.identity.unbindPty(stopped)
      }
      if (this.identity.incarnations.get(stopped)?.handle === handle) {
        this.identity.removeIncarnation(stopped)
      }
      if (record) {
        this.identity.removeHandle(handle)
      }
    }
  }

  /** The handle of the slept agent in this pane, which takes input as an idle agent does; null when
   *  the pane runs a process, never slept, or sleeps under the user's own Sleep. */
  handleForPane(paneKey: string | null | undefined): string | null {
    const pane = paneKey ? parsePaneKey(paneKey) : null
    const leaf = pane
      ? this.identity.leaves.get(runtimeLeafKey(pane.tabId, pane.leafId))
      : undefined
    if (!leaf) {
      // An unmounted pane answers to the handle its saved sleep record names.
      this.host.watchRecords()
      const named = paneKey ? this.host.recordIndex.records.get(paneKey)?.terminalHandle : undefined
      return named && this.paneForHandle(named)?.paneKey === paneKey ? named : null
    }
    const handle = this.host.leafHandles.handleOf(leaf)
    return handle && this.paneForHandle(handle) ? handle : null
  }

  /** The connected process a handle names; works for window panes, which own their handles, and for
   *  a resume into an unmounted pane, whose takeover left the name only on the resumed process. A
   *  handle record still on the stopped process is not awake until the takeover moves it. */
  wokenPtyId(handle: string): string | null {
    const record = this.identity.handles.get(handle)
    const ptyId = record ? record.ptyId : this.identity.firstReversePtyId(handle)
    return ptyId && this.identity.ptys.get(ptyId)?.connected === true ? ptyId : null
  }

  /** Whether a slept handle's pane is still there: a move keeps its leaf id, a reload is not settled,
   *  and a window graph that went away leaves nothing to answer for it. */
  paneState(
    handle: string,
    leafId: string | null,
    paneKey: string | null
  ): 'open' | 'closed' | 'lost' {
    if (leafId === null || this.host.getGraphStatus() === 'reloading') {
      return 'open'
    }
    if (this.host.getGraphStatus() !== 'ready') {
      return 'lost'
    }
    const record = this.identity.handles.get(handle)
    if (record && this.identity.leaves.has(runtimeLeafKey(record.tabId, record.leafId))) {
      return 'open'
    }
    const leaf = this.findLeafById(leafId)
    if (leaf) {
      // A reload re-mints slept names lazily; another name in the pane means this one is gone. A pane
      // mounted for its wake is unnamed until it resumes under the name its record saved.
      const named = this.host.leafHandles.handleOf(leaf)
      return named === handle ||
        (named === null &&
          leaf.ptyId === null &&
          paneKey !== null &&
          this.host.recordIndex.records.get(paneKey)?.terminalHandle === handle)
        ? 'open'
        : 'lost'
    }
    // A reloading window can publish its panes late; only a closed tab also drops the sleep record.
    return paneKey && this.host.recordIndex.records.has(paneKey) ? 'open' : 'closed'
  }
}

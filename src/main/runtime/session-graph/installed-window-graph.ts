import { DirtyPtyTracker } from '../terminal/surface/dirty-pty-tracker'
import type { ComposedGraphDelta } from '../terminal/surface/incremental-main-surface-composer'
import { LeafRecordReuse } from './unchanged-leaf-record'
import type { WindowGraphDeps } from './window-graph-contract'

export type IncrementalInstallStart = {
  /** Terminals touched since the last install; null means every bound pane needs a look. */
  dirtyPtyIds: ReadonlySet<string> | null
  /** A first dispatch context gives every bound pane a handle, not only the changed ones. */
  settleAllBoundLeaves: boolean
  hasDispatchContexts: boolean
}

/** What the last install left behind, which lets the next one patch it instead of walking every pane. */
export class InstalledWindowGraph {
  readonly leafRecords = new LeafRecordReuse()
  /** Panes that keep their terminal although the graph named none for them yet. */
  readonly provisionalRetainedLeafKeys = new Set<string>()

  private readonly dirtyPtys = new DirtyPtyTracker(true)
  private followsPtys = false
  private token: symbol | null = null
  private structureVersion = -1
  private authoritativeWindowId: number | null = null
  private hadDispatchContexts = false

  constructor(
    private readonly deps: Pick<WindowGraphDeps, 'window' | 'records' | 'orchestration'>
  ) {}

  /** Whether the delta starts from exactly this graph, with no pane or tab changed behind its back. */
  isBaseOf(delta: ComposedGraphDelta): boolean {
    return (
      this.token !== null &&
      this.token === delta.fromToken &&
      this.structureVersion === this.deps.records.terminalIdentity.graphStructureVersion
    )
  }

  beginFull(): void {
    this.followPtys()
    this.dirtyPtys.reset()
    this.provisionalRetainedLeafKeys.clear()
    this.authoritativeWindowId = this.deps.window.authoritativeWindowId
    this.hadDispatchContexts = this.hasDispatchContexts()
  }

  endFull(token: symbol | null): void {
    this.token = token
    if (token !== null) {
      this.structureVersion = this.deps.records.terminalIdentity.graphStructureVersion
    }
  }

  beginIncremental(): IncrementalInstallStart {
    this.followPtys()
    const hasDispatchContexts = this.hasDispatchContexts()
    const touched = this.dirtyPtys.take()
    const sameWindow = this.authoritativeWindowId === this.deps.window.authoritativeWindowId
    return {
      dirtyPtyIds: sameWindow ? touched : null,
      settleAllBoundLeaves: hasDispatchContexts && !this.hadDispatchContexts,
      hasDispatchContexts
    }
  }

  endIncremental(token: symbol, { hasDispatchContexts }: IncrementalInstallStart): void {
    this.token = token
    this.structureVersion = this.deps.records.terminalIdentity.graphStructureVersion
    this.authoritativeWindowId = this.deps.window.authoritativeWindowId
    this.hadDispatchContexts = hasDispatchContexts
  }

  /** The touched terminals were taken but not looked at, so the next install must look at all of them. */
  abandonIncremental(): void {
    this.dirtyPtys.markAll()
  }

  private followPtys(): void {
    if (this.followsPtys) {
      return
    }
    this.followsPtys = true
    this.dirtyPtys.markAll()
    const { handleTouches } = this.deps.records.terminalIdentity
    handleTouches.listenPty(this.dirtyPtys.mark)
    handleTouches.listenInstallPty(this.dirtyPtys.mark)
  }

  private hasDispatchContexts(): boolean {
    return Boolean(this.deps.orchestration.openedDb?.dispatchLookup.hasAnyDispatchContexts())
  }
}

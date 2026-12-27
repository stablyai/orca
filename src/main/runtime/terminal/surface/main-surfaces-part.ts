import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import type { MainSurfaces, MainSurfacesDeps } from './main-surfaces-contract'
import { sameMainPaneRecordFacts, type MainPaneRecordFacts } from './main-pane-record-change'
import { MainSurfacePublisher } from './main-terminal-surface-publisher'
import { mainPtysForPane } from './pty-pane-query'
import type { MainTerminalSurfaces } from './terminal-surface-index'

export class MainSurfacesPart implements MainSurfaces {
  private made: MainSurfacePublisher | null = null

  constructor(private readonly deps: MainSurfacesDeps) {}

  get started(): MainSurfacePublisher | null {
    return this.made?.started ? this.made : null
  }

  publisher(): MainSurfacePublisher {
    this.made ??= new MainSurfacePublisher(this.deps.tabs().mainSurfacesHost())
    return this.made
  }

  ownsWorkspace(worktreeId: string): boolean {
    return this.started?.ownsWorkspace(worktreeId) === true
  }

  ptysForPane(paneKey: string): readonly string[] | null {
    return this.made ? mainPtysForPane(this.made.surfaces(), paneKey) : null
  }

  capturePtysForPane(): (paneKey: string) => readonly string[] | null {
    let captured: MainTerminalSurfaces | null | undefined
    return (paneKey) => {
      if (captured === undefined) {
        captured = this.made?.surfaces() ?? null
      }
      return captured ? mainPtysForPane(captured, paneKey) : null
    }
  }

  holdsTerminal(ptyId: string): boolean {
    return (this.started?.findPaneForPty(ptyId) ?? null) !== null
  }

  bindsUnendedTerminal(
    ptyId: string,
    recorded: { verdict: { status: string } } | undefined
  ): boolean {
    const status = recorded?.verdict.status
    return status !== 'exited' && status !== 'unverifiable' && this.holdsTerminal(ptyId)
  }

  paneHoldsSession(
    paneKey: string,
    panePtyIds: readonly string[],
    exited: (ptyId: string) => boolean
  ): boolean {
    if (panePtyIds.length > 0) {
      return panePtyIds.some((ptyId) => !exited(ptyId))
    }
    const { started } = this
    const pane = parsePaneKey(paneKey)
    return !started || !pane || started.paneOf(pane.tabId, pane.leafId) !== null
  }

  withBoundLeaves(
    leaves: Iterable<{ worktreeId: string; ptyId: string | null }>
  ): { worktreeId: string; ptyId: string | null }[] {
    return [...leaves, ...(this.started?.boundLeaves() ?? [])]
  }

  terminalRegistered(ptyId: string, worktreeId?: string): void {
    this.made?.terminalRegistered(ptyId, worktreeId)
  }

  terminalRecordChanged(
    prior: MainPaneRecordFacts | undefined,
    next: MainPaneRecordFacts & { ptyId: string }
  ): void {
    if (prior && sameMainPaneRecordFacts(prior, next)) {
      return
    }
    const { started } = this
    const bound = started?.workspacesBinding(next.ptyId)
    if (started && bound?.size) {
      started.terminalChanged(prior ? [...bound, prior.worktreeId, next.worktreeId] : bound)
    }
  }

  resumeAfterQuitAborted(): void {
    this.made?.resumeAfterQuitAborted()
  }
}

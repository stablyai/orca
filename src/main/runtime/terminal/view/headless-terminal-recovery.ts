import type { TerminalOscLinkRange } from '../../../../shared/terminal/links/terminal-osc-link-ranges'

export type HeadlessTerminalRecoveryHost = {
  preferProviderSnapshot(ptyId: string): void
  dispose(ptyId: string): void
  seed(
    ptyId: string,
    data: string,
    size: { cols: number; rows: number },
    metadata: { cwd?: string | null; oscLinks?: TerminalOscLinkRange[] }
  ): void
  getTerminalSize(ptyId: string): { cols: number; rows: number } | null
  resize(ptyId: string, cols: number, rows: number): void
  track(ptyId: string, data: string, seq: number): void
  markHydrated(ptyId: string): void
}

/** Rebuilds main's headless copy of a terminal from the screen the window serialized. */
export class HeadlessTerminalRecovery {
  constructor(private readonly host: HeadlessTerminalRecoveryHost) {}

  replaceFromRendererSnapshot(
    ptyId: string,
    snapshot: {
      data: string
      cols: number
      rows: number
      cwd?: string | null
      oscLinks?: TerminalOscLinkRange[]
    },
    trailingOutput: { data: string; seq: number }[] = []
  ): void {
    if (!snapshot.data) {
      return
    }
    // Why: a redraw byte can create a suffix-only model before the renderer settles; replace it with the exact snapshot already sent mobile.
    this.host.preferProviderSnapshot(ptyId)
    this.host.dispose(ptyId)
    this.host.seed(
      ptyId,
      snapshot.data,
      { cols: snapshot.cols, rows: snapshot.rows },
      { cwd: snapshot.cwd, oscLinks: snapshot.oscLinks }
    )
    // Why: a hidden pane answers at its own size; later bytes paint the PTY grid.
    const ptyGrid = this.host.getTerminalSize(ptyId)
    if (ptyGrid) {
      this.host.resize(ptyId, ptyGrid.cols, ptyGrid.rows)
    }
    for (const chunk of trailingOutput) {
      this.host.track(ptyId, chunk.data, chunk.seq)
    }
    // The seed's write chain owns subsequent live bytes; suppress on-data hydration from replacing this known-good seed.
    this.host.markHydrated(ptyId)
  }
}

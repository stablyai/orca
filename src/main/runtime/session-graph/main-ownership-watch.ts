import type { ScopedSessionTitleAuthority } from '../session-tabs/publication/session-title-publisher'
import { trackMainOwnershipShift } from './window-graph-stale-leaves'

/** The workspaces main owns while one graph installs: recording a terminal can move its workspace. */
export class MainOwnershipWatch {
  private owned: ReadonlySet<string> | null

  constructor(
    private readonly readOwned: () => ReadonlySet<string> | null,
    private readonly titleAuthority: ScopedSessionTitleAuthority | null
  ) {
    this.owned = readOwned()
  }

  isStill(owned: ReadonlySet<string> | null): boolean {
    return this.owned === owned
  }

  /** Tells the title authority of workspaces that changed hands since the last look. */
  recheck(): void {
    this.owned = trackMainOwnershipShift(this.titleAuthority, this.owned, this.readOwned())
  }
}

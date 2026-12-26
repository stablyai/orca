export type HookRowWorkspace = (row: {
  paneKey: string
  worktreeId?: string
  connectionId?: string | null
}) => string | undefined | null

/** Where every ingress (local hooks, terminal, remote, launch) files a row, before any owner,
 *  dedupe or saved-identity check reads its workspace. */
export class HookRowWorkspaceFiling {
  private resolve: HookRowWorkspace | null = null

  setResolver(resolve: HookRowWorkspace | null): void {
    this.resolve = resolve
  }

  /** The workspace a row reporting `worktreeId` is filed under; null drops it. */
  workspaceFor(
    paneKey: string,
    worktreeId: string | undefined,
    connectionId: string | null
  ): string | undefined | null {
    return this.resolve ? this.resolve({ paneKey, worktreeId, connectionId }) : worktreeId
  }

  /** A row as filed (`workspaceFor`); null drops it. */
  file<T extends Parameters<HookRowWorkspace>[0]>(row: T): T | null {
    const filed = this.workspaceFor(row.paneKey, row.worktreeId, row.connectionId ?? null)
    if (filed === null) {
      return null
    }
    return filed === row.worktreeId ? row : { ...row, worktreeId: filed }
  }
}

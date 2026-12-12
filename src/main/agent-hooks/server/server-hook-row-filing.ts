import { AgentHookServerTmuxStatus } from './server-tmux-status'

export type HookRowWorkspace = (row: {
  paneKey: string
  worktreeId?: string
  connectionId?: string | null
}) => string | undefined | null

/** Where every ingress (local hooks, terminal, remote, launch) files a row, before any owner,
 *  dedupe or saved-identity check reads its workspace. */
export abstract class AgentHookServerHookRowFiling extends AgentHookServerTmuxStatus {
  private hookRowWorkspace: HookRowWorkspace | null = null

  /** Files each row under its terminal's workspace (a teammate's own, in a shared agent's Home); a
   *  null answer drops the row. Without one, rows keep the workspace they report. */
  setHookRowWorkspace(resolve: HookRowWorkspace | null): void {
    this.hookRowWorkspace = resolve
  }

  /** The workspace a row reporting `worktreeId` is filed under; null drops it. */
  protected filedHookWorkspace(
    paneKey: string,
    worktreeId: string | undefined,
    connectionId: string | null
  ): string | undefined | null {
    return this.hookRowWorkspace
      ? this.hookRowWorkspace({ paneKey, worktreeId, connectionId })
      : worktreeId
  }

  /** A row as filed (`filedHookWorkspace`); null drops it. */
  protected fileHookRow<T extends Parameters<HookRowWorkspace>[0]>(row: T): T | null {
    const filed = this.filedHookWorkspace(row.paneKey, row.worktreeId, row.connectionId ?? null)
    if (filed === null) {
      return null
    }
    return filed === row.worktreeId ? row : { ...row, worktreeId: filed }
  }

  protected fileLocalHookRow<T extends Parameters<HookRowWorkspace>[0]>(
    row: T | null,
    source: string,
    body: unknown
  ): T | null {
    return row ? this.fileHookRow(row) : this.rearmIgnoredDshHook(source, body)
  }
}

import type { RuntimeLeafRecord } from '../records/runtime-terminal-state-records'
import type { TerminalIdentitySource } from '../identity/terminal-identity-source'
import { runtimeLeafKey } from '../records/runtime-leaf-record-projection'
import type { TerminalHandles } from '../identity/terminal-handles'
import {
  isShownReadyTerminalTab,
  shownTerminalHandle
} from '../../session-lifecycle/projection/mobile-terminal-ready-pty'
import { inSearchScope, terminalSearchScopes } from '../wait/active-worktree-context-fallback'
import type { RuntimeMobileSessionProjectionHost } from '../../session-lifecycle/projection/runtime-mobile-session-projection-contract'
import type { RuntimeMobileSessionTabsResult } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { MobileSessionSnapshotsByWorktree } from '../../session-tabs/publication/mobile-session-snapshots-by-worktree'

export type ActiveTerminalLookupHost = {
  readonly snapshots: MobileSessionSnapshotsByWorktree
  getProjectionHost(): RuntimeMobileSessionProjectionHost
  readHostSession(): Parameters<typeof terminalSearchScopes>[1]
  resolveWorkspace(selector: string): Promise<{ id: string }>
  isGraphReady(): boolean
  assertGraphReady(): void
  /** One workspace's tabs, or every listed workspace's when none is named. */
  readSessionTabs(worktreeId: string | null): Promise<readonly RuntimeMobileSessionTabsResult[]>
  listTerminals(worktreeSelector: string | undefined): Promise<{ terminals: { handle: string }[] }>
}

/** Finds the terminal a command means when it names none: the one shown, else the first listed. */
export class ActiveTerminalLookup {
  constructor(
    private readonly host: ActiveTerminalLookupHost,
    private readonly identity: TerminalIdentitySource,
    private readonly handles: TerminalHandles
  ) {}

  // Omitted --terminal follows the current worktree's active terminal, like browser active-tab resolution.
  async resolve(
    worktreeSelector?: string,
    options: { requireUnambiguous?: boolean } = {}
  ): Promise<string> {
    const targetWorktreeId = worktreeSelector
      ? (await this.host.resolveWorkspace(worktreeSelector)).id
      : null
    // Active-tab focus cannot establish the caller's identity.
    const scopes = options.requireUnambiguous
      ? [targetWorktreeId]
      : terminalSearchScopes(targetWorktreeId, this.host.readHostSession())
    if (!this.host.isGraphReady()) {
      const frames = await this.host.readSessionTabs(targetWorktreeId)
      for (const scope of scopes) {
        const shown = frames
          .filter((frame) => inSearchScope(frame.worktree, scope))
          .flatMap((frame) => frame.tabs)
          .find(isShownReadyTerminalTab)
        if (shown && !options.requireUnambiguous) {
          return shown.terminal
        }
        const listed = await this.host.listTerminals(
          worktreeSelector ?? (scope ? `id:${scope}` : undefined)
        )
        // Multiple terminals make any identity claim an arbitrary guess.
        if (options.requireUnambiguous && listed.terminals.length > 1) {
          throw new Error('no_active_terminal')
        }
        const first = listed.terminals[0]?.handle
        if (first) {
          return first
        }
      }
      throw new Error('no_active_terminal')
    }
    this.host.assertGraphReady()

    for (const scope of scopes) {
      const handle = this.findInGraph(scope, options.requireUnambiguous ?? false)
      if (handle) {
        return handle
      }
    }
    throw new Error('no_active_terminal')
  }

  private findInGraph(targetWorktreeId: string | null, requireUnambiguous: boolean): string | null {
    // An unnamed identity claim still counts teammates' terminals: the caller may sit in one.
    const inScope = (worktreeId: string) =>
      inSearchScope(worktreeId, targetWorktreeId) || (requireUnambiguous && !targetWorktreeId)
    // Why: every terminal tab has an activeLeafId, so the tab loop alone picks the leftmost tab.
    if (!requireUnambiguous && targetWorktreeId) {
      const snapshot = this.host.snapshots.get(targetWorktreeId)
      const shown = snapshot && shownTerminalHandle(snapshot, this.host.getProjectionHost())
      if (shown) {
        return shown
      }
    } else if (!requireUnambiguous) {
      for (const [worktreeId, snapshot] of this.host.snapshots) {
        const shown =
          inScope(worktreeId) && shownTerminalHandle(snapshot, this.host.getProjectionHost())
        if (shown) {
          return shown
        }
      }
    }

    // Prefer last-focused panes only outside identity claims.
    for (const tab of requireUnambiguous ? [] : this.identity.tabs.values()) {
      if (!inScope(tab.worktreeId)) {
        continue
      }
      if (!tab.activeLeafId) {
        continue
      }
      const leafKey = runtimeLeafKey(tab.tabId, tab.activeLeafId)
      const leaf = this.identity.leaves.get(leafKey)
      if (leaf) {
        return this.handles.issueLeaf(leaf)
      }
    }

    // An arbitrary identity guess can attribute worker_done to a sibling and settle its tokenless dispatch.
    // Worker children carry ORCA_TERMINAL_HANDLE; ordinary structured chats instead use ORCA_STRUCTURED_SESSION so the CLI refuses guesses even with one pane.
    const candidates: RuntimeLeafRecord[] = []
    for (const leaf of this.identity.leaves.values()) {
      if (!inScope(leaf.worktreeId)) {
        continue
      }
      if (!requireUnambiguous) {
        return this.handles.issueLeaf(leaf)
      }
      candidates.push(leaf)
      if (candidates.length > 1) {
        break
      }
    }
    return candidates.length === 1 ? this.handles.issueLeaf(candidates[0]!) : null
  }
}

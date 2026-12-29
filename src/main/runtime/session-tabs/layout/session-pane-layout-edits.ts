import type { TerminalPaneLayoutNode } from '#shared/workspace-layout/terminal-tab-types'
import { windowOwns } from '../person/person-workspace-target'
import { paneTitlesForDesktopWindow } from '../publication/desktop-pane-title-forwarding'
import type { SessionTabEditsDeps } from '../session-tab-edits-contract'
import { resolveMobileSessionHostTabId } from './mobile-session-tab-order'

type PaneLayoutEdit = {
  tabId: string
  root: TerminalPaneLayoutNode | null
  expandedLeafId: string | null
  chatLeafId?: string | null
  titlesByLeafId?: Record<string, string>
  renamedLeafIds?: string[]
}

/** A client's split geometry and pane names. Host-owned PTY bindings and the active pane stay as they are. */
export class SessionPaneLayoutEdits {
  constructor(
    private readonly deps: Pick<SessionTabEditsDeps, 'window' | 'catalog' | 'sessions' | 'tabs'>
  ) {}

  async update(worktreeSelector: string, requested: PaneLayoutEdit): Promise<{ updated: true }> {
    const { window, catalog, tabs } = this.deps
    const worktreeId =
      catalog.getExplicitSessionWorktreeIdSelector(worktreeSelector) ??
      (await catalog.resolveWorkspaceSelector(worktreeSelector)).id
    // Resolve legacy raw ids to the host tab id, matching tab-prop persistence.
    const snapshot = tabs.mobileSessionTabsByWorktree.get(worktreeId)
    const hostTabId =
      (snapshot && resolveMobileSessionHostTabId(snapshot, requested.tabId)) ?? requested.tabId
    // Main owns pane renames; pass only geometry onward.
    const edit = await tabs.mainLayoutRenames.namePanes(worktreeId, hostTabId, requested)

    // Attached renderers own geometry; forward only explicitly renamed panes so stale resent maps cannot overwrite host names.
    if (windowOwns(worktreeId) && window.hasAuthoritativeWindow()) {
      this.renamePanesInWindow(worktreeId, hostTabId, edit)
      return { updated: true }
    }
    const saved = tabs.savedHeadlessTabs.setPaneLayout(worktreeId, { ...edit, tabId: hostTabId })
    if (saved) {
      tabs.publishedHeadlessTabs.setPaneLayout(worktreeId, {
        tabId: hostTabId,
        root: saved.root,
        expandedLeafId: saved.expandedLeafId,
        chatLeafId: saved.chatLeafId ?? null,
        ...(saved.titlesByLeafId ? { titlesByLeafId: saved.titlesByLeafId } : {})
      })
    }
    return { updated: true }
  }

  private renamePanesInWindow(
    worktreeId: string,
    hostTabId: string,
    { root, titlesByLeafId, renamedLeafIds }: PaneLayoutEdit
  ): void {
    const { window, sessions } = this.deps
    const renamed = new Set(renamedLeafIds)
    if (!titlesByLeafId || renamed.size === 0 || !window.notifier?.setPaneTitle) {
      return
    }
    const tab = sessions
      .getWorkspaceSessionForWorktree(worktreeId)
      ?.tabsByWorktree[worktreeId]?.find((candidate) => candidate.id === hostTabId)
    const titles = paneTitlesForDesktopWindow({ root, titlesByLeafId, tab })
    for (const { leafId, title } of titles.filter(({ leafId }) => renamed.has(leafId))) {
      // A failed send must fail the call, so the client retries rather than dropping it.
      if (!window.notifier.setPaneTitle(hostTabId, leafId, title, worktreeId)) {
        throw new Error('runtime_unavailable')
      }
    }
  }
}

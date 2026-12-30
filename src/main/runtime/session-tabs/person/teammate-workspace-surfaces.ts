// Which tab list a terminal or page belongs to: a terminal's by the workspace it is filed under, a
// page's by the stamp on its record (`holder`). The host's lists hold none of a teammate's, and a
// teammate's own workspace none of the host's.
import { randomUUID } from 'node:crypto'
import { isPersonWorkspaceKey } from '#shared/workspace/identity/person-workspace-key'
import { mintServePtySessionId } from '#shared/terminal/pty/lifecycle/pty-session-id-format'
import type { RuntimeMobileSessionTabsSnapshot } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { TeammateTabListKey } from '../../../bots/team-share/teammate-rules'
import { TEAMMATE_HOMES_SESSION_PARTITION } from '#shared/workspace-session/teammate-homes-session-partition'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import type { RuntimeMobileSessionSnapshotTab } from '#shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import { normalizeMobileSessionTabSelection } from '../layout/mobile-session-tab-selection'
import { holderOfTabList, tabListOfPty } from './person-workspace-target'
import type { RuntimeKey } from '../../construction/runtime-key'
import { getRuntimeBrowserPageRegistry } from '../../browser/client-pages/runtime-browser-page-registry'

type Stamped = Parameters<typeof tabListOfPty>[0]

/** A list keeps only its own terminals and pages; a record not yet made stays where it is. */
export function withOwnSurfacesOnly(
  snapshot: RuntimeMobileSessionTabsSnapshot,
  ptys: ReadonlyMap<string, Stamped>,
  runtime: RuntimeKey
): RuntimeMobileSessionTabsSnapshot {
  const elsewhere = (record: Stamped | undefined) =>
    record !== undefined && tabListOfPty(record) !== snapshot.worktree
  return withoutHeldTabs(snapshot, (tab) => {
    if (tab.type === 'terminal') {
      return Boolean(tab.ptyId && elsewhere(ptys.get(tab.ptyId)))
    }
    const page =
      tab.type === 'browser' && tab.browserPageId
        ? getRuntimeBrowserPageRegistry(runtime).getPage(tab.browserPageId)
        : undefined
    return Boolean(page && page.workspaceId !== snapshot.worktree)
  })
}

/** The teammate a page is published for while it starts, by the id it starts under. A terminal
 *  needs none: its id names the workspace it is filed under. */
export class HeldPageStarts {
  /** A page by the id it starts under, until its list holds it. */
  startingHolder(id: string): TeammateTabListKey | undefined {
    return this.starting.get(id)
  }

  private readonly starting = new Map<string, TeammateTabListKey>()

  async whileStarting<T>(
    ptyId: string | undefined,
    holder: TeammateTabListKey | undefined,
    start: () => Promise<T>
  ): Promise<T> {
    const release = this.hold(ptyId, holder)
    try {
      return await start()
    } finally {
      release()
    }
  }

  /** Holds the stamp until the returned release. */
  hold(id: string | undefined, holder: TeammateTabListKey | undefined): () => void {
    if (!id || !holder) {
      return () => {}
    }
    this.starting.set(id, holder)
    return () => this.starting.delete(id)
  }
}

/** The teammate a saved page belongs to: the one whose own workspace saved it before a restart. */
export function savedPageHolder(
  saved: WorkspaceSessionState | undefined,
  browserPageId: string
): TeammateTabListKey | undefined {
  const lists = Object.entries(saved?.clientHostedBrowserPagesByWorktree ?? {})
  const list = lists.find(([, rows]) => rows.some((row) => row.browserPageId === browserPageId))
  return list ? holderOfTabList(list[0]).holder : undefined
}

/** The teammate a page is published for: opened in their own workspace, or saved there before a
 *  restart. */
export function heldPageOf(
  starts: HeldPageStarts,
  store: { getWorkspaceSession?(partition: string): WorkspaceSessionState } | null | undefined,
  browserPageId: string
): TeammateTabListKey | null {
  return (
    starts.startingHolder(browserPageId) ??
    savedPageHolder(
      store?.getWorkspaceSession?.(TEAMMATE_HOMES_SESSION_PARTITION),
      browserPageId
    ) ??
    null
  )
}

/** The one place a teammate's terminal gets its key: starting in `list` (their own workspace), on
 *  any host, it takes an id naming that workspace, so every reader (a reattach, the window's PTY
 *  delivery, inventory) files it there from the id alone. */
export function teammateTerminalStart(list: string): { sessionId?: string; isNewSession?: true } {
  return isPersonWorkspaceKey(list)
    ? { sessionId: mintServePtySessionId(list, randomUUID()), isNewSession: true }
    : {}
}

/** A teammate's create in their own workspace (`workspace.id`), under `teammateTerminalStart`'s id. */
export function heldTerminalCreate<O extends { holder?: TeammateTabListKey; sessionId?: string }>(
  workspace: { id: string },
  opts: O
): O {
  return opts.holder && !opts.sessionId ? { ...opts, ...teammateTerminalStart(workspace.id) } : opts
}

/** The snapshot without the tabs `held` names, from its groups too. */
function withoutHeldTabs(
  snapshot: RuntimeMobileSessionTabsSnapshot,
  held: (tab: RuntimeMobileSessionSnapshotTab) => boolean
): RuntimeMobileSessionTabsSnapshot {
  const gone = snapshot.tabs.filter(held)
  if (gone.length === 0) {
    return snapshot
  }
  const goneIds = new Set(
    gone.flatMap((tab) =>
      tab.type === 'terminal'
        ? [tab.id, tab.parentTabId]
        : tab.type === 'browser'
          ? [tab.id, tab.browserWorkspaceId]
          : [tab.id]
    )
  )
  return normalizeMobileSessionTabSelection({
    ...snapshot,
    tabs: snapshot.tabs.filter((tab) => !gone.includes(tab)),
    ...(snapshot.tabGroups
      ? {
          tabGroups: snapshot.tabGroups.map((group) => ({
            ...group,
            tabOrder: group.tabOrder.filter((id) => !goneIds.has(id)),
            activeTabId:
              group.activeTabId && goneIds.has(group.activeTabId) ? null : group.activeTabId
          }))
        }
      : {})
  })
}

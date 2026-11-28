// Which tab list a terminal or page belongs to: a terminal's by the workspace it is filed under, a
// page's by the stamp on its record (`holder`). The host's lists hold none of a teammate's, and a
// teammate's own workspace none of the host's.
import { randomUUID } from 'node:crypto'
import { isPersonWorkspaceKey } from '../../../../shared/workspace/identity/person-workspace-key'
import { mintServePtySessionId } from '../../../../shared/terminal/pty/lifecycle/pty-session-id-format'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { TeammateTabListKey } from '../../../bots/team-share/teammate-rules'
import { TEAMMATE_HOMES_SESSION_PARTITION } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { withoutHeldTabs } from './person-surface-rows'
import { holderOfTabList, tabListOfPty } from './person-workspace-target'

type Stamped = Parameters<typeof tabListOfPty>[0]

/** A list keeps only its own terminals and pages; a record not yet made stays where it is. */
export function withOwnSurfacesOnly(
  snapshot: RuntimeMobileSessionTabsSnapshot,
  ptyOf: (ptyId: string) => Stamped | undefined,
  pageOf: (
    browserPageId: string
  ) => { workspaceId: string; holder?: TeammateTabListKey } | undefined
): RuntimeMobileSessionTabsSnapshot {
  const elsewhere = (record: Stamped | undefined) =>
    record !== undefined && tabListOfPty(record) !== snapshot.worktree
  return withoutHeldTabs(snapshot, (tab) => {
    if (tab.type === 'terminal') {
      return Boolean(tab.ptyId && elsewhere(ptyOf(tab.ptyId)))
    }
    const page = tab.type === 'browser' && tab.browserPageId ? pageOf(tab.browserPageId) : undefined
    return Boolean(page && elsewhere({ worktreeId: page.workspaceId, holder: page.holder }))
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

/** The id a terminal starting in `list` takes: in a teammate's own workspace one naming it, so a
 *  local Home's daemon reattaches it there after a restart. An SSH Home's ids name sessions to
 *  reattach, so none is minted there; their lists' binding files it instead. */
export function teammateTerminalStart(
  list: string,
  connectionId: string | null | undefined
): { sessionId?: string; isNewSession?: true } {
  return isPersonWorkspaceKey(list) && !connectionId
    ? { sessionId: mintServePtySessionId(list, randomUUID()), isNewSession: true }
    : {}
}

/** A teammate's create in their own workspace (`workspace.id`), under `teammateTerminalStart`'s id. */
export function heldTerminalCreate<O extends { holder?: TeammateTabListKey; sessionId?: string }>(
  workspace: { id: string; connectionId?: string | null },
  opts: O
): O {
  return opts.holder && !opts.sessionId
    ? { ...opts, ...teammateTerminalStart(workspace.id, workspace.connectionId) }
    : opts
}

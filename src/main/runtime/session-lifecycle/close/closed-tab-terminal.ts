import type { RuntimeMobileSessionTabsSnapshot as Snapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeMobileSessionTerminalTab as Row } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type { RuntimePtyController } from '../../terminal/lifecycle/runtime-pty-controller-contract'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import {
  collectOtherTabPtyIds,
  collectTabPtyIds
} from '../../../../shared/workspace-session/workspace-session-terminal-tab-close'
import { parseAppSshPtyId } from '../../../../shared/remote-runtime/ssh/ssh-pty-id'
import { isTerminalTabPinnedInSession } from '../../session-tabs/terminal-retirement/paired-host-terminal-close'
import {
  captureMobileTerminalPane,
  publishedPtyId,
  stopMobileTerminalPane
} from './stop-mobile-terminal-pane'

/** Whether the terminal belongs to the tab: main holds it there, or, switch-on, in no pane. */
export function terminalIsOfTab(heldTabId: string | null, parentTabId: string): boolean {
  return heldTabId === parentTabId || heldTabId === null
}

type Close = {
  worktreeId: string
  tabId: string
  force?: boolean
  authorizedPty?: RuntimePtyWorktreeRecord
  snapshot: Snapshot
  latest: () => Snapshot | undefined
  sessions: () => WorkspaceSessionState[]
  find: (row: Row) => RuntimePtyWorktreeRecord | null
  unchanged: () => boolean
}

function bindings(row: Row) {
  return [row.ptyId, ...Object.values(row.parentLayout?.ptyIdsByLeafId ?? {})].filter(
    (id): id is string => !!id
  )
}

function otherOwners(close: Close) {
  const shared = new Set<string>()
  for (const row of close.latest()?.tabs ?? []) {
    if (row.type === 'terminal' && row.parentTabId !== close.tabId) {
      for (const id of bindings(row)) {
        shared.add(id)
      }
    }
  }
  for (const session of close.sessions()) {
    collectOtherTabPtyIds(session, close.tabId, shared)
  }
  return shared
}

export function prepareHeadlessTerminalClose(close: Close) {
  const { tabId, worktreeId, snapshot, authorizedPty, sessions } = close
  const rows = snapshot.tabs.filter(
    (tab): tab is Row => tab.type === 'terminal' && tab.parentTabId === tabId
  )
  const panes = rows.map((row) =>
    captureMobileTerminalPane(
      row,
      close.latest,
      (published) =>
        close.find(published) ??
        (authorizedPty && publishedPtyId(published) === authorizedPty.ptyId ? authorizedPty : null),
      sessions
    )
  )
  const pinned = () =>
    !close.force &&
    (close
      .latest()
      ?.tabs.some((tab) => tab.type === 'terminal' && tab.parentTabId === tabId && tab.isPinned) ||
      sessions().some((session) => isTerminalTabPinnedInSession(session, close)))
  if (pinned()) {
    throw new Error('terminal_tab_pinned')
  }
  const persisted = (session: WorkspaceSessionState) => {
    const tab = session.tabsByWorktree[worktreeId]?.find((item) => item.id === tabId)
    return collectTabPtyIds(session, tabId, tab?.ptyId)
  }
  const ids = new Set(rows.flatMap(bindings))
  for (const pane of panes) {
    if (pane.ptyId) {
      ids.add(pane.ptyId)
    }
  }
  for (const session of sessions()) {
    for (const id of persisted(session)) {
      ids.add(id)
    }
  }
  const shared = otherOwners(close)
  const exclusive = [...ids].filter((id) => !shared.has(id))
  const retained = [...ids].filter((id) => shared.has(id))
  const sharingUnchanged = () => {
    const others = otherOwners(close)
    return retained.every((id) => others.has(id))
  }
  const current = () =>
    close.unchanged() &&
    !pinned() &&
    sessions().every((session) => [...persisted(session)].every((id) => ids.has(id))) &&
    (!retained.length || sharingUnchanged()) &&
    panes.every((pane) => pane.current()) &&
    !close
      .latest()
      ?.tabs.some(
        (row) =>
          row.type === 'terminal' &&
          row.parentTabId === tabId &&
          bindings(row).some((id) => !ids.has(id))
      )
  return {
    current,
    ssh: (projected: string[]) => {
      const others = otherOwners(close)
      return new Set(
        [...exclusive, ...projected].filter((id) => parseAppSshPtyId(id) && !others.has(id))
      )
    },
    async stopLocal(controller: RuntimePtyController | null) {
      for (const id of exclusive) {
        if (parseAppSshPtyId(id)) {
          continue
        }
        const allowed = () => current() && !otherOwners(close).has(id)
        const pane = panes.find((candidate) => candidate.ptyId === id)
        // A saved ID alone authorizes an absence probe, never a kill.
        const stopped = pane
          ? await pane.stop(controller, false, allowed)
          : await stopMobileTerminalPane(
              controller,
              () => null,
              () => id,
              false,
              allowed
            )
        if (!stopped) {
          return false
        }
      }
      return current()
    }
  }
}

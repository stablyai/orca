import type { Bot } from '../../../../shared/bot-types'
import { structuredAgentSessionIdOfTab } from '../../../../shared/agent-session/view/structured-agent-session-tab'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { sharedHomeAgent } from '../../../bots/team-share/chat-tab-person'
import type { TabListRef, TabPerson } from '../../../bots/team-share/teammate-rules'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  hasValidMobileTerminalTabIdentity,
  mobileTerminalTabPaneKey
} from '../../session-lifecycle/projection/runtime-mobile-session-projection'
import {
  teammateOfPty,
  type RuntimePtyWorktreeRecord
} from '../../terminal/records/runtime-terminal-state-records'

export type StatusTabListLookupHost = {
  getBots(): Bot[]
  getChatPerson(sessionId: string): TabPerson
  getPtyIdForHandle(handle: string): string | null
  getPty(ptyId: string): RuntimePtyWorktreeRecord | undefined
  getPtyForPane(paneKey: string): RuntimePtyWorktreeRecord | null
  getWorktreeIdForPane(paneKey: string): string | null
  getSnapshots(): ReadonlyMap<string, RuntimeMobileSessionTabsSnapshot>
}

/** Finds the tab list a hook-reported status row belongs to. */
export class StatusTabListLookup {
  private unplacedLogged = false

  constructor(private readonly host: StatusTabListLookupHost) {}

  /** The list a hook-reported status row is in, by the stamp on the record any of its keys name: a
   *  chat's (whom it acts for), a terminal's PTY (by handle, host pane, or the teammate surface holding
   *  it), else a host layout pane. Null when none does: an unknown holder is never the host's. */
  find(identity: {
    paneKey: string
    worktreeId?: string
    terminalHandle?: string
  }): TabListRef | null {
    const pane = parsePaneKey(identity.paneKey)
    const sessionId = pane ? structuredAgentSessionIdOfTab(pane.tabId) : null
    const conversation = sessionId
      ? getStructuredAgentSessionHost()?.deps.store.getConversation(sessionId)
      : undefined
    if (sessionId && conversation) {
      const workspaceId = conversation.location.workspaceId
      // Only a shared agent's Home has teammate tab lists; everywhere else every chat belongs to
      // the workspace's own host list, so skip the per-chat SQLite reads while still owing its version.
      const person = sharedHomeAgent(workspaceId, this.host.getBots())
        ? this.host.getChatPerson(sessionId)
        : 'owner'
      return {
        workspaceId,
        holder: person === 'owner' ? undefined : person
      }
    }
    const handlePtyId = identity.terminalHandle
      ? this.host.getPtyIdForHandle(identity.terminalHandle)
      : null
    const pty =
      (handlePtyId ? this.host.getPty(handlePtyId) : undefined) ??
      this.host.getPtyForPane(identity.paneKey) ??
      undefined
    if (pty) {
      return { workspaceId: pty.worktreeId, holder: teammateOfPty(pty) }
    }
    const hostPane = sessionId
      ? null
      : (this.host.getWorktreeIdForPane(identity.paneKey) ??
        this.hostSnapshotHoldingPane(identity.paneKey, identity.worktreeId))
    if (hostPane) {
      return { workspaceId: hostPane, holder: undefined }
    }
    if (!this.unplacedLogged) {
      this.unplacedLogged = true
      console.warn(
        '[session-tabs] a status row names no chat, terminal or pane here; no list hears it'
      )
    }
    return null
  }

  /** The workspace whose host session list holds a terminal tab by this pane key (a sleeping or
   *  restored one with no PTY or window pane, or a legacy numeric pane). Held terminals are never in
   *  it (`withoutPersonSurfaces`). */
  private hostSnapshotHoldingPane(paneKey: string, worktreeId?: string): string | null {
    const candidates = worktreeId ? [worktreeId] : [...this.host.getSnapshots().keys()]
    return (
      candidates.find((candidate) =>
        this.host
          .getSnapshots()
          .get(candidate)
          ?.tabs.some(
            (tab) =>
              tab.type === 'terminal' &&
              hasValidMobileTerminalTabIdentity(tab) &&
              mobileTerminalTabPaneKey(tab) === paneKey
          )
      ) ?? null
    )
  }
}

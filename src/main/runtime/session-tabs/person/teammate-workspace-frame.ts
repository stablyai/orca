// A teammate's own workspace in a shared agent's Home, read by their devices as the Home itself.
import {
  folderWorkspaceKey,
  parseWorkspaceKey
} from '../../../../shared/workspace/identity/workspace-scope'
import { structuredAgentSessionIdOfTab } from '../../../../shared/agent-session/view/structured-agent-session-tab'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import {
  isPersonWorkspaceKey,
  parsePersonWorkspaceKey
} from '../../../../shared/workspace/identity/person-workspace-key'
import { TEAMMATE_HOMES_SESSION_PARTITION } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import {
  WORKSPACE_SESSION_FIELD_OWNERSHIP,
  type WorkspaceSessionFieldOwnership
} from '../../../../shared/workspace-session/workspace-session-host-field-ownership'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { isTeammatePty, ptyWorkspaceOf } from '../../terminal/records/pty-audience'
import { botShareUsable } from '../../../../shared/bots/bot-team-shares'
import type { RuntimeMobileSessionTabsResult } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { OrcaRuntimeWithScheduleMobileSessionTabsChanged } from '../publication/session-tabs-change-publication'
import type { RpcCallerScope } from '../../rpc/callers/rpc-caller-scope'
import {
  tabListTeammate,
  teammateTabListKey,
  type TabPerson,
  type TeammateTabListKey
} from '../../../bots/team-share/teammate-rules'
import { closeFinishedBotChat } from '../../../bots/bot-finished-chat-close'
import {
  holderOfTabList,
  personTabListOf,
  resolveTabListTarget,
  toWireTabList,
  windowOwns
} from './person-workspace-target'
import { findAddressedSessionTab } from '../layout/addressed-session-tab'
import { openEditorFileThroughLayoutOwner } from '../../files/editor-open-through-layout-owner'
import { isSafeMobileRelativePath } from '../../files/mobile-file-kind'
import { joinWorktreeRelativePath } from '../../files/paths/runtime-relative-paths'

export abstract class OrcaRuntimeWithTeammateWorkspaceFrame extends OrcaRuntimeWithScheduleMobileSessionTabsChanged {
  /** The workspace a terminal's hook row is filed under: its terminal's, which is a teammate's own
   *  for theirs. A row from a terminal not known here, in an agent's Home (any host) or naming no
   *  workspace while agents exist, is dropped: it may be a teammate's, and the owner's is never told
   *  on a guess. A chat's row is the chat's own. */
  hookRowWorkspace(row: {
    paneKey: string
    worktreeId?: string
    connectionId?: string | null
  }): string | undefined | null {
    const pty = this.getPtyRecordForPaneKey(row.paneKey)
    if (pty) {
      return isTeammatePty(pty.ptyId, pty) ? pty.worktreeId : row.worktreeId
    }
    if (structuredAgentSessionIdOfTab(parsePaneKey(row.paneKey)?.tabId ?? '') !== null) {
      return row.worktreeId
    }
    const agents = this.bots.list()
    if (!row.worktreeId) {
      return agents.length > 0 ? null : row.worktreeId
    }
    const home = parseWorkspaceKey(row.worktreeId)
    const agentsHome =
      home?.type === 'folder' &&
      agents.some((bot) => bot.folderWorkspaceId === home.folderWorkspaceId)
    return agentsHome ? null : row.worktreeId
  }

  /** A teammate's own workspace as their devices read it: their Home (`toWireTabList`). */
  protected override teammateWorkspaceFrame(
    list: string,
    includeAgentSenders = true,
    projectFor?: { clientNavigationId: string | undefined }
  ): RuntimeMobileSessionTabsResult {
    const framed = this.teammateWorkspaceSnapshot(list, includeAgentSenders)
    // Its devices' picks are kept by their own workspace, so they apply before it goes out as the Home.
    return toWireTabList(
      projectFor
        ? this.projectMobileSessionTabsForClient(framed, projectFor.clientNavigationId)
        : framed
    ).frame
  }

  protected override teammateWorkspaceSnapshot(
    list: string,
    includeAgentSenders = true
  ): RuntimeMobileSessionTabsResult {
    this.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(list)
    const existing = this.mobileSessionTabsByWorktree.get(list)
    if (!existing && !this.teammateListHeldTabs(list) && this.teammateStillShared(list)) {
      // Home has not opened yet (still opening or failed to open): answer unpublished so the
      // teammate's desktop never seeds an unwanted first terminal into an empty frame.
      return this.emptyMobileSessionTabsResult(list, null, includeAgentSenders)
    }
    // Read empty, it is published empty, so its first tab moves it to a new version, not a new list.
    const snapshot =
      existing ??
      this.storeMobileSessionSnapshot(list, {
        ...this.emptyMobileSessionTabsResult(list, 0, false),
        publicationEpoch: `headless:${Date.now().toString(36)}`
      })
    const frame = this.toMobileSessionTabsResult(snapshot)
    return includeAgentSenders ? this.withMobileSessionTabSenders(frame) : frame
  }

  /** Whether a teammate's own list has held a tab: this run (any tab write moves it past the version a
   *  read mints it empty at), or saved by an earlier one. Until it has, `teammateHomeFirst` opens their
   *  Home into it before any tab-list call of theirs. */
  teammateListHeldTabs(list: string): boolean {
    const live = this.mobileSessionTabsByWorktree.get(list)
    if (live && (live.tabs.length > 0 || live.snapshotVersion > 0)) {
      return true
    }
    const saved = this.store?.getWorkspaceSession?.(TEAMMATE_HOMES_SESSION_PARTITION)
    return saved?.unifiedTabs?.[list] !== undefined || saved?.tabsByWorktree?.[list] !== undefined
  }

  /** The stamp a caller's terminal in `worktreeSelector` takes: theirs in their agent's Home. */
  async tabListHolderOf(
    worktreeSelector: string | undefined,
    scope: RpcCallerScope | undefined
  ): Promise<TeammateTabListKey | undefined> {
    if (worktreeSelector === undefined || scope?.kind !== 'bot-share') {
      return undefined
    }
    const selector = await this.tabListSelectorOf(worktreeSelector, scope)
    return selector === worktreeSelector
      ? undefined
      : holderOfTabList(selector.slice('id:'.length)).holder
  }

  /** The selector a caller's tab write on `worktreeSelector` lands in: their own workspace in their
   *  agent's Home (`resolveTabListTarget`), else the one it names. Physical work (files, git, the
   *  terminal's folder) keeps the selector the caller sent. */
  async tabListSelectorOf(
    worktreeSelector: string,
    scope: RpcCallerScope | undefined
  ): Promise<string> {
    if (scope?.kind !== 'bot-share') {
      return worktreeSelector
    }
    const worktreeId =
      this.getExplicitSessionWorktreeIdSelector(worktreeSelector) ??
      (await this.resolveWorkspaceSelector(worktreeSelector)).id
    const { list } = resolveTabListTarget(this.store?.getBots?.() ?? [], worktreeId, scope)
    return list === worktreeId ? worktreeSelector : `id:${list}`
  }

  /** The teammate's own list a browser call lands in (`tabListSelectorOf`): in the workspace it
   *  names, else their agent's Home. Undefined when there is none (another workspace, no agent), which
   *  `TEAMMATE_BROWSER_METHODS` answers as an empty list, never the host's. */
  async browserTabListOf(
    params: { worktree?: string },
    scope: RpcCallerScope | undefined
  ): Promise<string | undefined> {
    if (scope?.kind !== 'bot-share') {
      return undefined
    }
    const agent = this.store?.getBots?.().find((bot) => bot.id === scope.botId)
    const worktree =
      params.worktree ?? (agent ? `id:${folderWorkspaceKey(agent.folderWorkspaceId)}` : undefined)
    if (worktree === undefined) {
      return undefined
    }
    const selector = await this.tabListSelectorOf(worktree, scope)
    return selector === worktree ? undefined : selector.slice('id:'.length)
  }

  /** The teammate whose own workspace a terminal's PTY is filed under, by its handle
   *  (`teammateOfTerminalHandle`): no window graph is read, so a reload never hides one. */
  terminalHolderOfHandle(handle: string): TeammateTabListKey | undefined {
    const teammate = this.teammateOfTerminalHandle(handle)
    return teammate ? teammateTabListKey(teammate) : undefined
  }

  /** A teammate's own workspace lives as long as their usable share of the agent: once the share or
   *  the agent is gone, each of theirs ends as a removed workspace does. Its terminals are found by
   *  their K-minted ids and stopped here in main, with no window's say; then the workspace removal
   *  drops its pages, list and saved row. `inventory` also asks the hosts for terminals this run
   *  never registered: at startup, a teammate's left running by an earlier one. */
  async endUnsharedTeammateWorkspaces(opts: { inventory?: boolean } = {}): Promise<void> {
    const listed = opts.inventory ? await this.ptyController?.listProcesses?.() : undefined
    const ptyIds = new Set([...this.ptysById.keys(), ...(listed ?? []).map((info) => info.id)])
    const filed = (ptyId: string) => ptyWorkspaceOf(ptyId, this.ptysById.get(ptyId))
    const saved = this.store?.getWorkspaceSession?.(TEAMMATE_HOMES_SESSION_PARTITION)
    const keys = new Set(
      [
        ...this.mobileSessionTabsByWorktree.keys(),
        ...[...ptyIds].map(filed),
        ...savedWorkspaceIds(saved)
      ].filter((key): key is string => isPersonWorkspaceKey(key))
    )
    for (const key of keys) {
      // Read as each one ends, never from before an await: a share made meanwhile keeps its workspace.
      if (this.teammateStillShared(key)) {
        continue
      }
      for (const ptyId of ptyIds) {
        if (filed(ptyId) === key) {
          await this.stopTeammatePty(ptyId)
        }
      }
      if (this.store && !this.teammateStillShared(key)) {
        await this.removeWorktreeMetadataAndHistory(this.store, key)
      }
    }
  }

  /** Whether a teammate's own workspace's person still has a usable share of its agent, now. */
  private teammateStillShared(key: string): boolean {
    const ref = parsePersonWorkspaceKey(key)
    return (this.store?.getBots?.() ?? []).some(
      (bot) =>
        bot.id === ref?.botId &&
        bot.shares?.some(
          (share) =>
            share.kind === 'account' && share.accountId === ref.accountId && botShareUsable(share)
        )
    )
  }

  private async stopTeammatePty(ptyId: string): Promise<void> {
    try {
      await (this.ptyController?.stopAndWait?.(ptyId) ?? this.ptyController?.kill(ptyId))
    } catch (error) {
      console.warn(`[team-share] could not stop a removed teammate's terminal ${ptyId}`, error)
    }
  }

  /** A teammate opens a file in their agent's Home: an editor tab of their own workspace, opened the
   *  way a paired server opens one (main's layout), read from disk in the Home. A diff opens as on a
   *  windowless host: not at all. In a list the host's window holds, it opens there. */
  async openTabListFile(
    worktreeSelector: string,
    file: { relativePath: string; mode: 'edit' | 'diff'; oldPath?: string },
    caller: { person: TabPerson; clientNavigationId?: string; activate?: boolean }
  ): Promise<RuntimeMobileSessionTabsResult> {
    const worktree = await this.resolveWorkspaceSelector(worktreeSelector)
    const list = personTabListOf(this.store?.getBots?.() ?? [], worktree.id, caller.person)
    if (windowOwns(list)) {
      // A list the host's window holds (a worker workspace's, the owner's) opens it there, as
      // `files.open` does: beside its tabs, moving no screen but the caller's.
      await (file.mode === 'diff'
        ? this.openMobileDiff(worktreeSelector, file.relativePath, false, 'caller', file.oldPath)
        : this.openMobileFile(worktreeSelector, file.relativePath, 'caller'))
      return this.listMobileSessionTabs(worktreeSelector, caller.clientNavigationId)
    }
    for (const path of [file.relativePath, file.oldPath]) {
      if (path !== undefined && !isSafeMobileRelativePath(path)) {
        throw new Error('invalid_relative_path')
      }
    }
    if (file.mode === 'diff') {
      // As `openDiff` answers on a host with no window (runtime-file-command-state.ts).
      throw new Error('renderer_unavailable')
    }
    const filePath = joinWorktreeRelativePath(worktree.path, file.relativePath)
    await openEditorFileThroughLayoutOwner(
      {
        applyLayoutCommand: (command) => this.applyLayoutCommand(command),
        groupFor: (id) => this.editorOpenGroupFor(id),
        openInWindow: () => {
          throw new Error('renderer_unavailable')
        }
      },
      {
        worktreeId: list,
        filePath,
        relativePath: file.relativePath,
        runtimeEnvironmentId: undefined,
        navigation: 'caller'
      }
    )
    this.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(list, { force: true })
    this.notifyMobileSessionTabsChanged(list)
    const row = this.mobileSessionTabsByWorktree
      .get(list)
      ?.tabs.find(
        (tab) => (tab.type === 'file' || tab.type === 'markdown') && tab.filePath === filePath
      )
    if (row && caller.activate !== false && caller.clientNavigationId) {
      return this.activateMobileSessionTab(`id:${worktree.id}`, row.id, undefined, {
        person: caller.person,
        navigation: 'caller',
        clientNavigationId: caller.clientNavigationId
      })
    }
    return this.teammateWorkspaceFrame(list, true, {
      clientNavigationId: caller.clientNavigationId
    })
  }

  /** A teammate's activate in their agent's Home picks the tab in their own workspace, answered as
   *  their Home (`toWireTabList`). */
  override async activateMobileSessionTab(
    ...[worktreeSelector, tabId, leafId, opts]: Parameters<
      OrcaRuntimeWithScheduleMobileSessionTabsChanged['activateMobileSessionTab']
    >
  ): ReturnType<OrcaRuntimeWithScheduleMobileSessionTabsChanged['activateMobileSessionTab']> {
    const worktreeId =
      this.getExplicitSessionWorktreeIdSelector(worktreeSelector) ??
      (await this.resolveWorkspaceSelector(worktreeSelector)).id
    const list = personTabListOf(this.store?.getBots?.() ?? [], worktreeId, opts.person)
    const selector = list === worktreeId ? worktreeSelector : `id:${list}`
    return toWireTabList(await super.activateMobileSessionTab(selector, tabId, leafId, opts)).frame
  }

  /** A teammate's own workspace closes its terminals, pages and files as a paired server does; a
   *  chat there, or a tab closed already, goes to its one owner. */
  override async closeMobileSessionTab(
    ...[worktreeSelector, tabId, options]: Parameters<
      OrcaRuntimeWithScheduleMobileSessionTabsChanged['closeMobileSessionTab']
    >
  ): ReturnType<OrcaRuntimeWithScheduleMobileSessionTabsChanged['closeMobileSessionTab']> {
    const named =
      this.getExplicitSessionWorktreeIdSelector(worktreeSelector) ??
      (await this.resolveWorkspaceSelector(worktreeSelector)).id
    const list = personTabListOf(this.store?.getBots?.() ?? [], named, options.person)
    const { holder } = holderOfTabList(list)
    if (!holder) {
      return super.closeMobileSessionTab(worktreeSelector, tabId, options)
    }
    this.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(list)
    const tab = findAddressedSessionTab(this.mobileSessionTabsByWorktree.get(list)?.tabs, tabId)
    if (tab && tab.type !== 'agent-session') {
      return super.closeMobileSessionTab(`id:${list}`, tabId, options)
    }
    const onClosed = options.watched
      ? undefined
      : (id: string) => closeFinishedBotChat(this, tabListTeammate(holder).botId, id, 'user')
    return this.personChatTabs.closeTeammateTab(holder, named, tabId, options, onClosed)
  }
}

/** Every workspace a saved session holds anything for, in any field kept by workspace. */
function savedWorkspaceIds(saved: Partial<WorkspaceSessionState> | undefined): string[] {
  const ownership: Readonly<Record<string, WorkspaceSessionFieldOwnership>> =
    WORKSPACE_SESSION_FIELD_OWNERSHIP
  return Object.entries(saved ?? {}).flatMap(([field, value]: [string, unknown]) => {
    if (ownership[field] === 'worktreeKeyed' && value && typeof value === 'object') {
      return Object.keys(value)
    }
    return ownership[field] === 'worktreeArray' && Array.isArray(value)
      ? value.filter((id): id is string => typeof id === 'string')
      : []
  })
}

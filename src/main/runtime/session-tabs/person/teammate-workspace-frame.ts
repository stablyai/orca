import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type {
  RuntimeMobileSessionTabsSnapshot,
  RuntimeMobileSessionTabsResult
} from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type { RuntimePtyController } from '../../terminal/lifecycle/runtime-pty-controller-contract'
import {
  isPersonWorkspaceKey,
  parsePersonWorkspaceKey
} from '#shared/workspace/identity/person-workspace-key'
import { TEAMMATE_HOMES_SESSION_PARTITION } from '#shared/workspace-session/teammate-homes-session-partition'
import {
  WORKSPACE_SESSION_FIELD_OWNERSHIP,
  type WorkspaceSessionFieldOwnership
} from '#shared/workspace-session/workspace-session-host-field-ownership'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import { ptyWorkspaceOf } from '../../terminal/records/pty-audience'
import { botShareUsable } from '#shared/bots/sharing/bot-team-shares'
import { isTeammateViewDevice } from '../../../bots/team-share/teammate-view-caller'
import { toWireTabList } from './person-workspace-target'

type TeammateWorkspaceFramesHost = {
  getStore(): RuntimeStore | null
  hydrate(list: string): void
  getRows(list: string): RuntimeMobileSessionTabsSnapshot | undefined
  storeRows(list: string, rows: RuntimeMobileSessionTabsSnapshot): RuntimeMobileSessionTabsSnapshot
  emptyResult(
    list: string,
    publishedEpoch: number | null,
    includeAgentSenders: boolean
  ): RuntimeMobileSessionTabsResult
  toResult(rows: RuntimeMobileSessionTabsSnapshot): RuntimeMobileSessionTabsResult
  withSenders(frame: RuntimeMobileSessionTabsResult): RuntimeMobileSessionTabsResult
  projectForClient(
    frame: RuntimeMobileSessionTabsResult,
    clientNavigationId: string | undefined
  ): RuntimeMobileSessionTabsResult
}

/** Reads a teammate's own workspace, which their devices see as the agent's Home itself. */
export class TeammateWorkspaceFrames {
  constructor(private readonly host: TeammateWorkspaceFramesHost) {}

  /** A teammate's own workspace as their devices read it: their Home (`toWireTabList`). */
  frame(
    list: string,
    includeAgentSenders = true,
    projectFor?: { clientNavigationId: string | undefined }
  ): RuntimeMobileSessionTabsResult {
    const viewed = isTeammateViewDevice(projectFor?.clientNavigationId ?? '')
    const framed = this.snapshot(list, includeAgentSenders, viewed)
    // Its devices' picks are kept by their own workspace, so they apply before it goes out as the Home.
    return toWireTabList(
      projectFor ? this.host.projectForClient(framed, projectFor.clientNavigationId) : framed
    ).frame
  }

  /** A teammate's own workspace as the host keeps it, under its own key. `viewed`: someone else looks. */
  snapshot(
    list: string,
    includeAgentSenders = true,
    viewed = false
  ): RuntimeMobileSessionTabsResult {
    this.host.hydrate(list)
    const existing = this.host.getRows(list)
    if (!existing && !this.hasHeldTabs(list) && teammateStillShared(this.host.getStore(), list)) {
      // Home has not opened yet (still opening or failed to open): answer unpublished so the
      // teammate's desktop never seeds an unwanted first terminal into an empty frame. A view opens
      // no Home and seeds nothing, so to it the list is empty.
      return this.host.emptyResult(list, viewed ? 0 : null, includeAgentSenders)
    }
    // Read empty, it is published empty, so its first tab moves it to a new version, not a new list.
    const snapshot =
      existing ??
      this.host.storeRows(list, {
        ...this.host.emptyResult(list, 0, false),
        publicationEpoch: `headless:${Date.now().toString(36)}`
      })
    const frame = this.host.toResult(snapshot)
    return includeAgentSenders ? this.host.withSenders(frame) : frame
  }

  /** Whether a teammate's own list has held a tab: this run (any tab write moves it past the version a
   *  read mints it empty at), or saved by an earlier one. Until it has, `teammateHomeFirst` opens their
   *  Home into it before any tab-list call of theirs. */
  hasHeldTabs(list: string): boolean {
    const live = this.host.getRows(list)
    if (live && (live.tabs.length > 0 || live.snapshotVersion > 0)) {
      return true
    }
    const saved = this.host.getStore()?.getWorkspaceSession(TEAMMATE_HOMES_SESSION_PARTITION)
    return saved?.unifiedTabs?.[list] !== undefined || saved?.tabsByWorktree?.[list] !== undefined
  }
}

type TeammateWorkspaceEndingHost = {
  getStore(): RuntimeStore | null
  getPtys(): ReadonlyMap<string, RuntimePtyWorktreeRecord>
  getPtyController(): RuntimePtyController | null
  getListedWorkspaces(): Iterable<string>
  removeWorkspace(store: RuntimeStore, key: string): Promise<unknown>
}

/** Ends a teammate's own workspace once their share of the agent is gone. */
export class TeammateWorkspaceEnding {
  constructor(private readonly host: TeammateWorkspaceEndingHost) {}

  /** A teammate's own workspace lives as long as their usable share of the agent: once the share or
   *  the agent is gone, each of theirs ends as a removed workspace does. Its terminals are found by
   *  their K-minted ids and stopped here in main, with no window's say; then the workspace removal
   *  drops its pages, list and saved row. `inventory` also asks the hosts for terminals this run
   *  never registered: at startup, a teammate's left running by an earlier one. */
  async endUnshared(opts: { inventory?: boolean } = {}): Promise<void> {
    const listed = opts.inventory
      ? await this.host.getPtyController()?.listProcesses?.()
      : undefined
    const ptyIds = new Set([
      ...this.host.getPtys().keys(),
      ...(listed ?? []).map((info) => info.id)
    ])
    const filed = (ptyId: string) => ptyWorkspaceOf(ptyId, this.host.getPtys().get(ptyId))
    const saved = this.host.getStore()?.getWorkspaceSession(TEAMMATE_HOMES_SESSION_PARTITION)
    const keys = new Set(
      [
        ...this.host.getListedWorkspaces(),
        ...[...ptyIds].map(filed),
        ...savedWorkspaceIds(saved)
      ].filter((key): key is string => isPersonWorkspaceKey(key))
    )
    for (const key of keys) {
      // Read as each one ends, never from before an await: a share made meanwhile keeps its workspace.
      if (teammateStillShared(this.host.getStore(), key)) {
        continue
      }
      for (const ptyId of ptyIds) {
        if (filed(ptyId) === key) {
          await this.stopPty(ptyId)
        }
      }
      const store = this.host.getStore()
      if (store && !teammateStillShared(store, key)) {
        await this.host.removeWorkspace(store, key)
      }
    }
  }

  private async stopPty(ptyId: string): Promise<void> {
    try {
      await (this.host.getPtyController()?.stopAndWait?.(ptyId) ??
        this.host.getPtyController()?.kill(ptyId))
    } catch (error) {
      console.warn(`[team-share] could not stop a removed teammate's terminal ${ptyId}`, error)
    }
  }
}

/** Whether a teammate's own workspace's person still has a usable share of its agent, now. */
function teammateStillShared(store: RuntimeStore | null, key: string): boolean {
  const ref = parsePersonWorkspaceKey(key)
  return (store?.getBots() ?? []).some(
    (bot) =>
      bot.id === ref?.botId &&
      bot.shares?.some(
        (share) =>
          share.kind === 'account' && share.accountId === ref.accountId && botShareUsable(share)
      )
  )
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

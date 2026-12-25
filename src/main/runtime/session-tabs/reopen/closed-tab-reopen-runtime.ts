// The runtime layer that keeps main's closed-tab stack: user closes record, session.tabs.reopenClosed pops.

import { closeInPersonTabList, type PersonTabListCloseHost } from '../person/person-tab-list-close'
import { OrcaRuntimeWithAgentQuestions } from '../../construction/orca-runtime-agent-questions'
import type { RuntimeSessionTabsReopenClosedResult } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { LayoutApplyReply } from '../../../../shared/workspace-layout/workspace-layout-command-types'
import type {
  LayoutCommandRunOptions,
  RuntimeLayoutApplyRun,
  WindowLayoutCommand,
  WindowLayoutCommandFollowUps
} from '../../terminal/layout/runtime-layout-apply'
import { paneKeyOf } from '../../../../shared/workspace-layout/workspace-layout-model'
import { withClosedTabPtyCleanup } from '../../terminal/recovery/layout-command-pane-starts'
import type { WorkspaceLayoutReads } from '../../terminal/surface/workspace-layout-stream'
import { findSavedBrowserPage } from '../../browser/headless/serve-browser-tab-layout'
import { runtimeBrowserCommandsFactorySupportsEngineCapability } from '../../browser/installation/runtime-browser-commands-factory'
import { BROWSER_SCREENCAST_LOCAL_STREAM_RUNTIME_CAPABILITY } from '../../../../shared/browser/runtime/browser-runtime-capabilities'
import { startedMainTerminalSurfaces } from '../../terminal/surface/main-terminal-surfaces'
import { ClosedTabReopenStack } from './closed-tab-reopen-stack'
import { splitWorktreeIdForFilesystem } from '../../../../shared/worktree/id'
import { rebasePathInsideRoot } from '../../../../shared/file-access/cross-platform-path'
import type { TabPerson } from '../../../bots/team-share/teammate-rules'
import {
  recordingLayoutClose,
  recordingUserClose,
  reopenClosedTab,
  type ClosedTabReopenHost
} from './closed-tab-reopen'

type ReopenCaller = {
  pairedDeviceId?: string
  clientKind?: 'mobile' | 'runtime'
  person: TabPerson
}

export abstract class OrcaRuntimeWithClosedTabReopen extends OrcaRuntimeWithAgentQuestions {
  abstract override get workspaceLayoutReads(): WorkspaceLayoutReads
  abstract override applyLayoutCommand(
    command: WindowLayoutCommand,
    run?: RuntimeLayoutApplyRun
  ): Promise<LayoutApplyReply>

  protected applySplitWorkspaceCommand(
    command: WindowLayoutCommand,
    run?: Pick<LayoutCommandRunOptions, 'admit' | 'visibility' | 'onApplied' | 'durable'>
  ): Promise<LayoutApplyReply> {
    return this.applyLayoutCommand(
      command,
      withClosedTabPtyCleanup(
        {
          owner: this,
          ptysById: this.ptysById,
          ptyController: this.ptyController,
          getLeavesForPty: (ptyId) => this.getLeavesForPty(ptyId),
          forgetRestoredPaneStart: (ptyId) => this.forgetRestoredPaneStart(ptyId),
          isPtyStopRequested: (ptyId) => this.isPtyStopRequested(ptyId),
          markPtyStopRequested: (ptyId) => this.markPtyStopRequested(ptyId),
          clearPtyStopRequest: (ptyId) => this.clearPtyStopRequest(ptyId)
        },
        command,
        run
      )
    )
  }

  /** A user's committed pane close retires the conversation it ended. A PTY-less close (host
   *  cleanup, a withdrawn launch) ends none; sleep and restart stop on purpose and keep theirs. */
  protected readonly layoutFollowUps: WindowLayoutCommandFollowUps = {
    isPaneReplacing: (...args) => this.isPaneReplacing(...args),
    pendingPaneMove: (...args) => this.pendingPaneMove(...args),
    onUserPaneClose: (close, { stoppedPtys }, { alreadyClosed }) => {
      // A stale close removed nothing: the pane may live on in another tab or workspace.
      if (alreadyClosed) {
        return
      }
      const pty = stoppedPtys?.[0]
      if (pty && this.intentionalPtyStops.claimExit(pty.ptyId, pty.incarnationId).length > 0) {
        return
      }
      const paneKey = paneKeyOf(close.tabId, close.leafId)
      if (pty) {
        this.retireUserClosedPaneResumeFn?.(paneKey)
      }
      // A terminal that died with an earlier run sends no exit to clear the pane's agent row.
      this.reconcileAgentStatusForEndedProcessFn?.([paneKey])
    },
    onTabNamed: (tabId, title) => {
      const panes = startedMainTerminalSurfaces(this)?.panesOfTab(tabId) ?? []
      // Only a sole pane takes the tab's name; split panes keep their own launch titles and renames.
      const ptyId = panes.length === 1 ? panes[0]?.ptyId : null
      const pty = ptyId ? this.ptysById.get(ptyId) : undefined
      if (pty?.manualTitle !== undefined) {
        pty.manualTitle = title
      }
    }
  }

  /** User-closed tabs of main-owned workspaces, for reopen. In memory only. */
  private readonly closedTabs = new ClosedTabReopenStack()

  override async closeMobileSessionTab(
    ...args: Parameters<OrcaRuntimeWithAgentQuestions['closeMobileSessionTab']>
  ): ReturnType<OrcaRuntimeWithAgentQuestions['closeMobileSessionTab']> {
    const [worktree, tabId, options] = args
    const close = () =>
      closeInPersonTabList(this.personTabListCloseHost(), args, (...tab) =>
        super.closeMobileSessionTab(...tab)
      )
    // Only main-owned layouts keep a reopen stack; the window keeps its own.
    // Teammate closes are not recorded on the owner's single closed-tab stack.
    return (options?.reason ?? 'user') === 'user' &&
      (options?.person === undefined || options.person === 'owner')
      ? recordingUserClose(this.closedTabReopenHost(), worktree, tabId, close)
      : close()
  }

  private personTabListCloseHost(): PersonTabListCloseHost {
    return {
      getBots: () => this.store?.getBots?.() ?? [],
      explicitWorktreeId: (selector) => this.getExplicitSessionWorktreeIdSelector(selector),
      resolveWorkspace: (selector) => this.resolveWorkspaceSelector(selector),
      hydrate: (list) => this.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(list),
      getRows: (list) => this.mobileSessionTabsByWorktree.get(list),
      closeTeammateTab: (...tab) => this.personChatTabs.closeTeammateTab(...tab)
    }
  }

  /** A workspace's folder rename keeps its reopen list, with paths under the new folder. */
  override notifyWorktreeFolderRenamed(
    repoId: string,
    oldWorktreeId: string,
    newWorktreeId: string
  ): void {
    super.notifyWorktreeFolderRenamed(repoId, oldWorktreeId, newWorktreeId)
    const oldRoot = splitWorktreeIdForFilesystem(oldWorktreeId)?.worktreePath
    const newRoot = splitWorktreeIdForFilesystem(newWorktreeId)?.worktreePath
    this.closedTabs.rename(oldWorktreeId, newWorktreeId, (path) =>
      oldRoot && newRoot ? (rebasePathInsideRoot(path, oldRoot, newRoot) ?? path) : path
    )
  }

  /** A removed workspace's reopen list goes with it. */
  protected override notifyMobileSessionTabsRemoved(worktreeId: string): void {
    super.notifyMobileSessionTabsRemoved(worktreeId)
    this.closedTabs.drop(worktreeId)
  }

  /** Main's closeTabs, recording the tabs a user close takes. */
  protected recordingLayoutClose(
    command: WindowLayoutCommand,
    apply: () => Promise<LayoutApplyReply>
  ): Promise<LayoutApplyReply> {
    // Only main-owned layouts keep a reopen stack.
    return recordingLayoutClose(this.closedTabReopenHost(), command, apply)
  }

  /** Reopens the newest user-closed tab main recorded for the workspace. */
  async reopenClosedSessionTab(
    worktree: string,
    caller: ReopenCaller = { person: 'owner' }
  ): Promise<RuntimeSessionTabsReopenClosedResult> {
    return reopenClosedTab(this.closedTabReopenHost(caller), worktree, caller.pairedDeviceId)
  }

  /** `caller`: the client that asked; only its screen follows the reopened tab. */
  private closedTabReopenHost(caller: ReopenCaller = { person: 'owner' }): ClosedTabReopenHost {
    const navigation = caller.clientKind ? ('caller' as const) : undefined
    const mainLayout = (worktreeId: string) => {
      const hostId = this.tryGetWorkspaceSessionHostIdForWorktree(worktreeId)
      return hostId
        ? this.workspaceLayoutReads.readPartition(hostId)?.layout.workspaces[worktreeId]
        : undefined
    }
    const unifiedTabs = (worktreeId: string) =>
      this.getWorkspaceSessionForWorktree(worktreeId)?.unifiedTabs?.[worktreeId] ?? []
    return {
      stack: this.closedTabs,
      resolveWorktreeId: async (selector) =>
        this.getExplicitSessionWorktreeIdSelector(selector) ??
        (await this.resolveWorkspaceSelector(selector)).id,
      layoutWorkspace: mainLayout,
      tabIdOf: (worktreeId, kind, entityId) =>
        unifiedTabs(worktreeId).find((tab) => tab.contentType === kind && tab.entityId === entityId)
          ?.id ?? null,
      browserPageOf: (worktreeId, browserTabId) => {
        const row = this.mobileSessionTabsByWorktree
          .get(worktreeId)
          ?.tabs.find((tab) => tab.type === 'browser' && tab.browserWorkspaceId === browserTabId)
        if (row?.type !== 'browser') {
          return undefined
        }
        return {
          url: row.url,
          clientHosted: row.placement?.kind === 'client' || !!row.clientHost,
          ...(row.browserProfileId ? { profileId: row.browserProfileId } : {})
        }
      },
      applyLayoutCommand: (command) => this.applyLayoutCommand(command),
      createTerminal: async (worktreeId, terminal) => {
        const created = await this.createMobileSessionTerminal(`id:${worktreeId}`, {
          ...(terminal.cwd ? { cwd: terminal.cwd } : {}),
          ...(terminal.shellOverride ? { shellOverride: terminal.shellOverride } : {}),
          ...(terminal.groupId ? { targetGroupId: terminal.groupId } : {}),
          activate: true,
          person: caller.person,
          ...(navigation ? { navigation } : {}),
          ...(caller.pairedDeviceId ? { clientNavigationId: caller.pairedDeviceId } : {})
        })
        return created.tab.parentTabId
      },
      createBrowser: async (worktreeId, page) => {
        // Closed tabs saved with no profile belong to built-in 'default', not a newer default pick.
        const profileId = page.profileId ?? 'default'
        const restoreServer =
          page.serverHosted &&
          profileId !== 'default' &&
          !caller.pairedDeviceId &&
          runtimeBrowserCommandsFactorySupportsEngineCapability(
            BROWSER_SCREENCAST_LOCAL_STREAM_RUNTIME_CAPABILITY
          )
        const { browserPageId } = await this.browserTabCreate(
          {
            url: page.url,
            worktree: `id:${worktreeId}`,
            profileId,
            ...(restoreServer ? { placement: { kind: 'server' as const } } : {}),
            ...(page.groupId ? { targetGroupId: page.groupId } : {}),
            activate: true,
            ...(navigation ? { navigation } : {})
          },
          caller
        )
        const session = this.getWorkspaceSessionForWorktree(worktreeId)
        // A window's tab lists the page in its record before the page's own saved row is written.
        return (
          (session && findSavedBrowserPage(session, worktreeId, browserPageId)?.tabId) ??
          [
            ...(mainLayout(worktreeId)?.browserTabs ?? []),
            ...(session?.browserTabsByWorktree?.[worktreeId] ?? [])
          ].find((tab) => tab.pageIds?.includes(browserPageId))?.id ??
          browserPageId
        )
      },
      showToCaller: async (worktreeId, tabId) => {
        if (!caller.pairedDeviceId) {
          return
        }
        const snapshot = await this.getMobileSessionTabsForWorktree(worktreeId, undefined, {
          includeAgentSenders: false
        })
        if (snapshot.tabs.some((tab) => tab.id === tabId)) {
          this.clientTabNavigation.apply(snapshot, tabId, 'caller', caller.pairedDeviceId)
        }
      },
      publishRows: (worktreeId) => {
        if (!this.hasAuthoritativeWindow()) {
          this.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(worktreeId, { force: true })
          this.notifyMobileSessionTabsChanged(worktreeId)
        }
      }
    }
  }
}

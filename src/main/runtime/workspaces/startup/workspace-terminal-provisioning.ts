import { randomUUID } from 'node:crypto'
import type { RuntimeRemoteFetchController } from '../../repositories/runtime-remote-fetch-controller'
import type { TerminalSplitOptions } from '../../terminal/launch/terminal-split-surface'
import type { RuntimeTerminalSplit } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import { OrcaRuntimeWithActivateManagedWorktree } from './workspace-activation'
import type { WorktreeTerminalProvisioningHost } from './runtime-worktree-terminal-provisioning'
import type { WorktreeStartupReadinessHost } from './runtime-worktree-startup-readiness'
import type { Worktree } from '../../../../shared/worktree/types'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import type { LayoutApplyReply } from '../../../../shared/workspace-layout/workspace-layout-command-types'
import type { WindowLayoutCommand } from '../../terminal/layout/runtime-layout-apply'
import {
  navigationTargetsHost,
  type RuntimeNavigationTarget
} from '../../../../shared/remote-runtime/session-graph/runtime-navigation'
import { readCreatedWorkspaceLaunch } from '../../../agent-launch/agent-launch-created-workspace'
import type {
  InitialSetupTabOwner,
  InitialSetupTabReservation
} from './initial-setup-tab-reservation'

export abstract class OrcaRuntimeWithGetWorktreeTerminalProvisioningHost extends OrcaRuntimeWithActivateManagedWorktree {
  abstract applyLayoutCommand(command: WindowLayoutCommand): Promise<LayoutApplyReply>

  abstract splitTerminal(
    handle: string,
    opts?: TerminalSplitOptions,
    createdWorktree?: Worktree
  ): Promise<RuntimeTerminalSplit>
  abstract resolveRemoteTrackingBase(
    ...args: Parameters<RuntimeRemoteFetchController['resolveRemoteTrackingBase']>
  ): ReturnType<RuntimeRemoteFetchController['resolveRemoteTrackingBase']>
  abstract hasRemoteTrackingRef(
    ...args: Parameters<RuntimeRemoteFetchController['hasRemoteTrackingRef']>
  ): ReturnType<RuntimeRemoteFetchController['hasRemoteTrackingRef']>
  abstract getOrStartRemoteTrackingBaseRefresh(
    ...args: Parameters<RuntimeRemoteFetchController['getOrStartRemoteTrackingBaseRefresh']>
  ): ReturnType<RuntimeRemoteFetchController['getOrStartRemoteTrackingBaseRefresh']>
  abstract fetchRemoteWithCache(
    ...args: Parameters<RuntimeRemoteFetchController['fetchRemoteWithCache']>
  ): ReturnType<RuntimeRemoteFetchController['fetchRemoteWithCache']>

  protected shouldProvisionWorktreeInBackground(navigation?: RuntimeNavigationTarget): boolean {
    return (
      navigationTargetsHost(navigation ?? 'host') &&
      (!this.notifier || this.graphStatus !== 'ready' || !this.hasAuthoritativeWindow())
    )
  }

  protected getWorktreeTerminalProvisioningHost(
    createdWorktree?: Worktree
  ): WorktreeTerminalProvisioningHost {
    // Switch point: main writes a default tab's look itself, window or none.
    if (ORCA_LAYOUT_OWNER_IS_MAIN) {
      return this.getLayoutOwnerTerminalProvisioningHost(createdWorktree)
    }
    return {
      canSpawn: () => Boolean(this.ptyController?.spawn),
      createTerminal: (selector, options) =>
        this.createTerminal(selector, options, createdWorktree),
      setTabTitle: async (handle, title) => {
        const { worktreeId, tabId } = this.getProvisionedTerminalTab(handle)
        // renameTerminal stamps a persistent pane title that would mask all later agent titles/status.
        this.notifier?.renameTerminal(tabId, title, worktreeId, { recordInteraction: false })
        if (!this.hasAuthoritativeWindow()) {
          this.persistHeadlessTerminalTitle(worktreeId, tabId, title)
          this.applyHeadlessSessionTabPropsToSnapshot(worktreeId, tabId, {
            title,
            customTitle: title.trim() || null
          })
        }
      },
      setTabColor: async (handle, color) => {
        const { worktreeId, tabId } = this.getProvisionedTerminalTab(handle)
        await this.setMobileSessionTabProps(`id:${worktreeId}`, { tabId, color })
      },
      getSetupTerminalTitle: () => this.getSetupTerminalTitle(),
      getPtyId: (handle) => this.getTerminalPtyIdForHandle(handle) ?? undefined,
      recordSetupCompletionToken: (ptyId, token) =>
        this.setupCompletionTokenByPtyId.set(ptyId, token),
      reserveInitialSetupTab: (worktreeId, owner) => this.reserveInitialSetupTab(worktreeId, owner)
    }
  }

  private getLayoutOwnerTerminalProvisioningHost(
    createdWorktree?: Worktree
  ): WorktreeTerminalProvisioningHost {
    const applied = (reply: LayoutApplyReply): boolean => {
      if (!reply.ok) {
        console.warn('[worktree-create] main refused a default tab write:', reply.code)
      }
      return reply.ok
    }
    return {
      canSpawn: () => Boolean(this.ptyController?.spawn),
      createTerminal: (selector, options) =>
        this.createTerminal(selector, options, createdWorktree),
      setTabTitle: async (handle, title) => {
        const { worktreeId, tabId } = this.getProvisionedTerminalTab(handle)
        const ok = applied(
          await this.applyLayoutCommand({
            type: 'renameTab',
            workspace: worktreeId,
            tabId,
            kind: 'custom',
            title
          })
        )
        // The window draws the title from main's frame; a headless phone still reads its snapshot (L238).
        if (ok && !this.hasAuthoritativeWindow()) {
          this.applyHeadlessSessionTabPropsToSnapshot(worktreeId, tabId, {
            title,
            customTitle: title.trim() || null
          })
        }
      },
      setTabColor: async (handle, color) => {
        const { worktreeId, tabId } = this.getProvisionedTerminalTab(handle)
        const ok = applied(
          await this.applyLayoutCommand({
            type: 'setTabProps',
            workspace: worktreeId,
            tabId,
            color
          })
        )
        if (ok && !this.hasAuthoritativeWindow()) {
          this.applyHeadlessSessionTabPropsToSnapshot(worktreeId, tabId, { color })
        }
      },
      getSetupTerminalTitle: () => this.getSetupTerminalTitle(),
      applyDefaultTabs: async (worktreeId, tabs) => {
        const reply = await this.applyLayoutCommand({
          type: 'applyDefaultTabs',
          workspace: worktreeId,
          tabs
        })
        return applied(reply) && reply.ok ? (reply.result.createdTabs ?? []) : null
      },
      getPtyId: (handle) => this.getTerminalPtyIdForHandle(handle) ?? undefined,
      recordSetupCompletionToken: (ptyId, token) =>
        this.setupCompletionTokenByPtyId.set(ptyId, token),
      reserveInitialSetupTab: (worktreeId, owner) => this.reserveInitialSetupTab(worktreeId, owner)
    }
  }

  readonly initialSetupTabByWorktree = new Map<string, InitialSetupTabReservation>()

  releaseInitialSetupTabForLaunch(worktreeId: string, launchId: string): void {
    const existing = this.initialSetupTabByWorktree.get(worktreeId)
    if (existing?.kind === 'agent-launch' && existing.launchId === launchId) {
      this.initialSetupTabByWorktree.delete(worktreeId)
    }
  }

  private reserveInitialSetupTab(
    worktreeId: string,
    owner: InitialSetupTabOwner
  ): { pane: { tabId: string; leafId: string }; release: () => void } | undefined {
    if (
      this.mobileSessionTabsByWorktree
        .get(worktreeId)
        ?.tabs.some((tab) => tab.type === 'agent-session')
    ) {
      return undefined
    }
    let reservation: InitialSetupTabReservation
    const tabId = randomUUID()
    const launch = owner.promisedAgentChat
      ? readCreatedWorkspaceLaunch(this, worktreeId)
      : undefined
    if (launch) {
      reservation = { kind: 'agent-launch', tabId, launchId: launch.launchId }
    } else if (owner.creationId && owner.creatorDeviceId) {
      reservation = {
        kind: 'workspace-creation',
        tabId,
        creationId: owner.creationId,
        creatorDeviceId: owner.creatorDeviceId
      }
    } else {
      return undefined
    }
    const leafId = randomUUID()
    this.initialSetupTabByWorktree.delete(worktreeId)
    this.initialSetupTabByWorktree.set(worktreeId, reservation)
    while (this.initialSetupTabByWorktree.size > 256) {
      const oldest = this.initialSetupTabByWorktree.keys().next().value
      if (oldest === undefined) {
        break
      }
      this.initialSetupTabByWorktree.delete(oldest)
    }
    return {
      pane: { tabId, leafId },
      release: () => {
        if (this.initialSetupTabByWorktree.get(worktreeId)?.tabId === tabId) {
          this.initialSetupTabByWorktree.delete(worktreeId)
        }
      }
    }
  }

  protected getProvisionedTerminalTab(handle: string): { worktreeId: string; tabId: string } {
    const pty = this.getLivePtyForHandle(handle)?.pty
    const recordedTabId = this.paneOfPty(pty).tabId
    if (pty && recordedTabId) {
      return { worktreeId: pty.worktreeId, tabId: recordedTabId }
    }
    // After graph adoption the handle names the window leaf, not the original runtime PTY.
    const { leaf } = this.getLiveLeafForHandle(handle)
    return { worktreeId: leaf.worktreeId, tabId: leaf.tabId }
  }

  protected getWorktreeStartupReadinessHost(): WorktreeStartupReadinessHost {
    return {
      getPtyId: (handle) => this.getLivePtyForHandle(handle)?.pty.ptyId ?? null,
      getForegroundProcess: (ptyId) => this.ptyController!.getForegroundProcess(ptyId),
      hasChildProcesses: (ptyId) =>
        this.ptyController!.hasChildProcesses?.(ptyId) ?? Promise.resolve(false),
      subscribeToData: (ptyId, listener) => this.subscribeToTerminalData(ptyId, listener),
      readRecentOutput: (ptyId) => this.recentPtyOutputById.get(ptyId)?.read(),
      write: (ptyId, data, inputKind) => this.ptyController?.write(ptyId, data, inputKind)
    }
  }

  async prefetchManagedWorktreeCreateBase(args: {
    repoSelector: string
    baseBranch?: string
  }): Promise<void> {
    if (!this.store) {
      throw new Error('runtime_unavailable')
    }

    const repo = await this.resolveRepoSelector(args.repoSelector)
    const store = this.requireStore()
    const [
      { prefetchWorktreeCreateBase },
      { prepareWorktreeCreateForRepo },
      { getWorktreeCreatePrefetchGitOptions }
    ] = await Promise.all([
      import('../../../workspaces/creation/worktree-create-base-prefetch'),
      import('../../../workspaces/creation/preparation/worktree-create-preparation'),
      import('../../../workspaces/execution-host/project-runtime-git-options')
    ])
    await prefetchWorktreeCreateBase({
      repo,
      baseBranch: args.baseBranch,
      runtime: this,
      gitOptions: getWorktreeCreatePrefetchGitOptions(store, repo),
      prepareCheckout: (base, beforeMaterialization) =>
        prepareWorktreeCreateForRepo(store, repo, base, beforeMaterialization)
    })
  }
}

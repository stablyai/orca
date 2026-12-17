// Main restores unshown live terminals and reconnect facts at startup/window load, including headless hosts.

import { teammateOfPty } from '../../terminal/records/runtime-terminal-state-records'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { worktreeIdentityKey, worktreeIdsEqual } from '../../../../shared/worktree/id'
import type { LayoutApplyReply } from '../../../../shared/workspace-layout/workspace-layout-command-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import {
  getLocalPtyBackendId,
  type LocalPtyBackendId
} from '../../../../shared/terminal/pty/lifecycle/pty-backend-id'
import { getSshConnectionManager } from '../../../ssh/targets/ssh-target-registry'
import { recordPtySurface } from '../../terminal/surface/pty-recorded-surface-topology'
import type { WindowLayoutCommand } from '../../terminal/layout/runtime-layout-apply'
import {
  placeUnshownLiveTerminals,
  placeUnshownLiveTerminalsBestEffort,
  type LiveTerminalPlacement
} from '../../terminal/adoption/unshown-live-terminal-placement'
import { onLocalPtyProviderRebound } from '../../../ipc/pty/provider/local-provider-rebound'
import {
  deriveShutdownReconnectFacts,
  type ShutdownReconnectFacts
} from '../../terminal/recovery/shutdown-reconnect-facts'
import { LegacyWorkerRuntimeRecovery } from '../../orchestration/terminal-authority/legacy-worker-runtime-recovery'
import {
  panesBoundToAnotherWorkspace,
  panesBoundToGoneLocalTerminals,
  panesBoundToLiveLocalTerminals
} from '../../terminal/recovery/foreign-pane-bindings'
import {
  type ExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../shared/execution-host/execution-host'
import type { ResolvedWorktree } from '../catalog/runtime-worktree-path-identity'
import { getExplicitWorktreeIdSelector } from '../catalog/runtime-worktree-selection'
import { followExportedPaneKeys } from '../../terminal/identity/exported-pane-key-follow'

export const FIRST_SURFACE_PLACEMENT_WAIT_MS = 500

export abstract class OrcaRuntimeWithRestoredTerminalPlacement extends LegacyWorkerRuntimeRecovery {
  abstract applyLayoutCommand(command: WindowLayoutCommand): Promise<LayoutApplyReply>
  protected abstract notePaneSleeping(paneKey: string): void
  protected abstract clearPaneSleepingStatus(paneKey: string): void

  private placementRun: Promise<LiveTerminalPlacement> | null = null
  private placementQueued: 'all' | Set<string> | null = null
  private placementPass: {
    run: Promise<LiveTerminalPlacement>
    scope: 'all' | ReadonlySet<string>
  } | null = null
  private stopFollowingProviderRebinds: (() => void) | null = null
  private localPtyProviderStartupAwaiter: (() => Promise<void>) | null = null

  setLocalPtyProviderStartupAwaiter(awaiter: (() => Promise<void>) | null): void {
    this.localPtyProviderStartupAwaiter = awaiter
  }

  /** Serialize startup, window, attach and provider-rebind placement; a call during a pass queues another so late terminals are included. Optional workspace scope supports sweeps. */
  placeUnshownLiveTerminals(worktreeId?: string): Promise<LiveTerminalPlacement> {
    this.stopFollowingProviderRebinds ??= onLocalPtyProviderRebound(
      () => void placeUnshownLiveTerminalsBestEffort(this)
    )
    const queued = this.placementQueued
    this.placementQueued =
      worktreeId === undefined || queued === 'all'
        ? 'all'
        : new Set([...(queued ?? []), worktreeId])
    if (this.placementRun) {
      return this.placementRun
    }
    const run = async (): Promise<LiveTerminalPlacement> => {
      let placement: LiveTerminalPlacement
      do {
        const scope = this.placementQueued ?? 'all'
        this.placementQueued = null
        this.placementPass = { run: this.placeUnshownLiveTerminalsOnce(scope), scope }
        placement = await this.placementPass.run
      } while (this.placementQueued)
      return placement
    }
    this.placementRun = run().finally(() => {
      this.placementRun = null
      this.placementPass = null
    })
    return this.placementRun
  }

  /** Place this workspace's unshown terminals before the window sweep reads its listing. */
  async placeUnshownLiveTerminalsOf(worktreeSelector: string): Promise<void> {
    const worktreeId = getExplicitWorktreeIdSelector(worktreeSelector)
    if (!worktreeId) {
      return
    }
    try {
      await this.placeUnshownLiveTerminals(worktreeId)
    } catch (error) {
      console.warn('[layout] showing live terminals failed:', error)
    }
  }

  /** First-surface creation waits for the current applicable pass, excluding queued passes. Cap at FIRST_SURFACE_PLACEMENT_WAIT_MS; slower placement may leave an extra tab. */
  protected livePlacementSettledFor(command: WindowLayoutCommand): Promise<unknown> | null {
    const pass = this.placementPass
    if (!('initial' in command) || !command.initial || !pass) {
      return null
    }
    // A sweep's pass places only its own workspace's terminals: another workspace waits for none.
    const { scope } = pass
    if (
      scope !== 'all' &&
      ![...scope].some((worktreeId) => worktreeIdsEqual(worktreeId, command.workspace))
    ) {
      return null
    }
    let timer: NodeJS.Timeout | undefined
    const cap = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, FIRST_SURFACE_PLACEMENT_WAIT_MS)
    })
    return Promise.race([pass.run.catch(() => {}), cap]).finally(() => clearTimeout(timer))
  }

  private async placeUnshownLiveTerminalsOnce(
    scope: 'all' | ReadonlySet<string>
  ): Promise<LiveTerminalPlacement> {
    // A sweep's pass leaves other workspaces, and their panes, as they are.
    if (scope === 'all') {
      await this.unbindPanesFromOtherWorkspacesTerminals()
    }
    // Resolve the catalog once, but never make a responsive owner wait for the other census.
    const resolved = await this.getResolvedWorktreeMap().catch((error: unknown) => {
      console.warn('[layout] live terminal workspace census failed:', error)
      return null
    })
    if (!resolved) {
      return { placed: [], declined: [] }
    }
    const workspaces = [
      ...resolved.values(),
      ...(this.store?.getFolderWorkspaces?.() ?? []).map((folder) =>
        this.folderWorkspaceToResolvedWorktree(folder)
      )
    ]
    const placements = await Promise.all([
      this.placeStandardOwnerAfterStartup(scope, workspaces),
      this.placeLocalOwner(scope, workspaces, 'rex')
    ])
    return {
      placed: placements.flatMap((placement) => placement.placed),
      declined: placements.flatMap((placement) => placement.declined)
    }
  }

  private async placeStandardOwnerAfterStartup(
    scope: 'all' | ReadonlySet<string>,
    workspaces: ResolvedWorktree[]
  ): Promise<LiveTerminalPlacement> {
    // Provider startup must not block the independent Rex census.
    if (!this.canRecoverPersistentLocalPtysFn()) {
      const startup =
        this.localPtyProviderStartupAwaiter?.() ??
        this.ptyController?.awaitLocalPtyProviderStartup?.()
      await startup?.catch(() => {})
    }
    if (!this.canRecoverPersistentLocalPtysFn()) {
      if (scope === 'all') {
        this.markDeadBoundPanesSleeping('default')
      }
      return { placed: [], declined: [] }
    }
    return this.placeLocalOwner(scope, workspaces, 'default')
  }

  private async placeLocalOwner(
    scope: 'all' | ReadonlySet<string>,
    workspaces: ResolvedWorktree[],
    localBackend: LocalPtyBackendId
  ): Promise<LiveTerminalPlacement> {
    let censusRead = false
    let observedIds: ReadonlySet<string> = new Set()
    const placement = await placeUnshownLiveTerminals({
      refreshInventory: async () => {
        const inventory = await this.refreshPtyWorktreeRecordsWithControllerInventory(
          workspaces,
          null,
          undefined,
          null,
          false,
          { localBackend }
        )
        const workspaceIds = new Set(workspaces.map((workspace) => workspace.id))
        censusRead = inventory !== null
        observedIds = inventory?.allLivePtyIds ?? new Set()
        return inventory && { ...inventory, workspaceIds }
      },
      // A teammate's terminal comes back in their own list, never as a tab of the host's window.
      ptys: () =>
        [...this.ptysById.values()].filter(
          (pty) =>
            observedIds.has(pty.ptyId) &&
            !teammateOfPty(pty) &&
            (scope === 'all' ||
              [...scope].some((worktreeId) => worktreeIdsEqual(worktreeId, pty.worktreeId)))
        ),
      paneOf: (pty) => this.paneOfPty(pty),
      // Window spawns hold the workspace lock through pane recording; pending registration also reserves its binding.
      isStillBinding: (pty) =>
        this.pendingPtyRegistrationIncarnations.has(pty.ptyId) ||
        this.terminalMutationLock.hasActiveSpawns(worktreeIdentityKey(pty.worktreeId)),
      hostIds: () => this.store?.getWorkspaceSessionHostIds?.() ?? [],
      session: (hostId) => this.store?.getWorkspaceSession?.(hostId),
      apply: (command) => this.applyLayoutCommand(command),
      recordPane: (ptyId, paneKey) => {
        const pty = this.ptysById.get(ptyId)
        const pane = parsePaneKey(paneKey)
        if (pty && pane) {
          recordPtySurface(this.terminalIdentity, pty)
          followExportedPaneKeys(this.ptysById.values(), (record) => this.paneOfPty(record).paneKey)
        }
      }
    })
    // Only a census that answered proves a terminal gone; an unread one leaves panes as they are.
    if (censusRead && scope === 'all') {
      this.reconcileLocalBoundPaneSleepStatuses(localBackend)
    }
    return placement
  }

  private markDeadBoundPanesSleeping(localBackend: LocalPtyBackendId): void {
    const session = this.store?.getWorkspaceSession?.(LOCAL_EXECUTION_HOST_ID)
    for (const paneKey of session
      ? panesBoundToGoneLocalTerminals(
          session,
          (ptyId) =>
            getLocalPtyBackendId(ptyId) !== localBackend ||
            this.ptysById.get(ptyId)?.connected === true
        )
      : []) {
      this.notePaneSleeping(paneKey)
    }
  }

  private reconcileLocalBoundPaneSleepStatuses(localBackend: LocalPtyBackendId): void {
    const session = this.store?.getWorkspaceSession?.(LOCAL_EXECUTION_HOST_ID)
    if (!session) {
      return
    }
    const isOtherBackend = (ptyId: string): boolean => getLocalPtyBackendId(ptyId) !== localBackend
    const isLive = (ptyId: string): boolean => this.ptysById.get(ptyId)?.connected === true
    for (const paneKey of panesBoundToLiveLocalTerminals(
      session,
      (ptyId) => !isOtherBackend(ptyId) && isLive(ptyId)
    )) {
      this.clearPaneSleepingStatus(paneKey)
    }
    for (const paneKey of panesBoundToGoneLocalTerminals(
      session,
      (ptyId) => isOtherBackend(ptyId) || isLive(ptyId)
    )) {
      this.notePaneSleeping(paneKey)
    }
  }

  /** A pane bound to a terminal another workspace owns starts fresh; that terminal is placed home. */
  private async unbindPanesFromOtherWorkspacesTerminals(): Promise<void> {
    const store = this.store
    for (const hostId of store?.getWorkspaceSessionHostIds?.() ?? []) {
      const session = store?.getWorkspaceSession?.(hostId)
      for (const binding of session ? panesBoundToAnotherWorkspace(session) : []) {
        const { worktreeId, ...pane } = binding
        await this.applyLayoutCommand({
          type: 'releasePaneTerminal',
          workspace: worktreeId,
          ...pane
        })
          .then((reply) => {
            if (!reply.ok) {
              console.warn('[layout] a pane kept another workspace terminal', reply.code)
            }
          })
          .catch((error: unknown) => {
            console.warn('[layout] a pane kept another workspace terminal', error)
          })
      }
    }
  }

  shutdownReconnectFactsFor(
    session: WorkspaceSessionState,
    partition: ExecutionHostId
  ): ShutdownReconnectFacts {
    const store = this.store
    return deriveShutdownReconnectFacts(session, {
      isLiveLocalPty: (ptyId) => {
        const pty = this.ptysById.get(ptyId)
        return pty?.connected === true && pty.connectionId === null
      },
      isKnownExited: (ptyId) => this.isPtyKnownExited(ptyId),
      sshStatusByTargetId: new Map(
        [...(getSshConnectionManager()?.getAllStates() ?? [])].map(([id, state]) => [
          id,
          state.status
        ])
      ),
      // The connection list is global: relay sessions in every partition name its targets.
      otherPartitions: () =>
        (store?.getWorkspaceSessionHostIds?.() ?? []).flatMap((hostId) => {
          const other = hostId === partition ? null : store?.getWorkspaceSession?.(hostId)
          return other ? [other] : []
        })
    })
  }
}

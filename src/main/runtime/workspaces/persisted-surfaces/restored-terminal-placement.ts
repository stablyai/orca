// Main restores unshown live terminals and reconnect facts at startup/window load, including headless hosts.

import { teammateOfPty } from '../../terminal/records/runtime-terminal-state-records'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { worktreeIdentityKey, worktreeIdsEqual } from '../../../../shared/worktree/id'
import type { LayoutApplyReply } from '../../../../shared/workspace-layout/workspace-layout-command-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { getSshConnectionManager } from '../../../ssh/targets/ssh-target-registry'
import { getSshHostServerStatus } from '../../../ssh/host-server/ssh-host-server-status'
import { allowsDirectSshRelay } from '../../../../shared/remote-runtime/ssh/managed-orcad-ssh-owner'
import type { SshConnectionStatus } from '../../../../shared/remote-runtime/ssh/ssh-types'
import { visibleSessionHostIds } from '../../../persistence/migrating-orcad-catalog/retained-source/orcad-retained-source-session'
import { hasPendingInitialOrcadMigrationForTarget } from '../../../persistence/migrating-orcad-catalog/cutover-journals/orcad-migration-cutover-journal'
import { appUserDataPath } from '../../../persistence/migrating-orcad-catalog/source/catalog/orcad-source-visibility'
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
import { getExplicitWorktreeIdSelector } from '../catalog/runtime-worktree-selection'
import { followExportedPaneKeys } from '../../terminal/identity/exported-pane-key-follow'

export const FIRST_SURFACE_PLACEMENT_WAIT_MS = 500

export abstract class OrcaRuntimeWithRestoredTerminalPlacement extends LegacyWorkerRuntimeRecovery {
  abstract applyLayoutCommand(command: WindowLayoutCommand): Promise<LayoutApplyReply>
  protected abstract notePaneSleeping(paneKey: string): void
  protected abstract clearPaneSleepingStatus(paneKey: string): void
  protected abstract getWorkspaceSessionHostIdForTab(worktreeId: string, tabId: string): string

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
    // Wait for local provider startup before concluding this host lacks persistent local PTYs.
    if (!this.canRecoverPersistentLocalPtysFn()) {
      const startup =
        this.localPtyProviderStartupAwaiter?.() ??
        this.ptyController?.awaitLocalPtyProviderStartup?.()
      await startup?.catch(() => {})
    }
    // A host that keeps no local terminals across restarts has none to find.
    if (!this.canRecoverPersistentLocalPtysFn()) {
      if (scope === 'all') {
        this.markDeadBoundPanesSleeping()
      }
      return { placed: [], declined: [] }
    }
    let censusRead = false
    const placement = await placeUnshownLiveTerminals({
      refreshInventory: async () => {
        // Project-group folder workspaces are not in the worktree map; they resolve on their own.
        const workspaces = [
          ...(await this.getResolvedWorktreeMap()).values(),
          ...(this.store?.getFolderWorkspaces?.() ?? []).map((folder) =>
            this.folderWorkspaceToResolvedWorktree(folder)
          )
        ]
        const inventory = await this.refreshPtyWorktreeRecordsWithControllerInventory(
          workspaces,
          null,
          undefined,
          null
        )
        const workspaceIds = new Set(workspaces.map((workspace) => workspace.id))
        censusRead = inventory !== null
        return inventory && { ...inventory, workspaceIds }
      },
      // A teammate's terminal comes back in their own list, never as a tab of the host's window.
      ptys: () =>
        [...this.ptysById.values()].filter(
          (pty) =>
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
      this.reconcileLocalBoundPaneSleepStatuses()
    }
    return placement
  }

  private markDeadBoundPanesSleeping(): void {
    const session = this.store?.getWorkspaceSession?.(LOCAL_EXECUTION_HOST_ID)
    for (const paneKey of session
      ? panesBoundToGoneLocalTerminals(
          session,
          (ptyId) => this.ptysById.get(ptyId)?.connected === true
        )
      : []) {
      this.notePaneSleeping(paneKey)
    }
  }

  private reconcileLocalBoundPaneSleepStatuses(): void {
    const session = this.store?.getWorkspaceSession?.(LOCAL_EXECUTION_HOST_ID)
    if (!session) {
      return
    }
    const isLive = (ptyId: string): boolean => this.ptysById.get(ptyId)?.connected === true
    for (const paneKey of panesBoundToLiveLocalTerminals(session, isLive)) {
      this.clearPaneSleepingStatus(paneKey)
    }
    for (const paneKey of panesBoundToGoneLocalTerminals(session, isLive)) {
      this.notePaneSleeping(paneKey)
    }
  }

  /** A pane bound to a terminal another workspace owns starts fresh; that terminal is placed home. */
  private async unbindPanesFromOtherWorkspacesTerminals(): Promise<void> {
    const store = this.store
    for (const hostId of store?.getWorkspaceSessionHostIds?.() ?? []) {
      const session = store?.getWorkspaceSession?.(hostId)
      const bindings = session
        ? panesBoundToAnotherWorkspace(session, (id) => this.localPriorWorktreeIds(hostId, id))
        : []
      for (const binding of bindings) {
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

  /** A moved local workspace's terminals keep the id they were minted under. */
  protected localPriorWorktreeIds(hostId: string, worktreeId: string): string[] | undefined {
    return hostId === LOCAL_EXECUTION_HOST_ID
      ? this.store?.getWorktreeMetaForHost?.(worktreeId, LOCAL_EXECUTION_HOST_ID)?.priorWorktreeIds
      : undefined
  }

  protected panePriorWorktreeIds(pane: { worktreeId: string; tabId: string }) {
    const hostId = this.getWorkspaceSessionHostIdForTab(pane.worktreeId, pane.tabId)
    return this.localPriorWorktreeIds(hostId, pane.worktreeId)
  }

  shutdownReconnectFactsFor(
    session: WorkspaceSessionState,
    partition: ExecutionHostId
  ): ShutdownReconnectFacts {
    const store = this.store
    const sshTargets = store?.getSshTargets?.() ?? []
    const sshTargetsById = new Map(sshTargets.map((target) => [target.id, target]))
    const sshStatusByTargetId = new Map<string, SshConnectionStatus>()
    for (const [id, state] of getSshConnectionManager()?.getAllStates() ?? []) {
      const target = sshTargetsById.get(id)
      const managedStatus = getSshHostServerStatus(id)
      // Managed-orcad and fenced targets own connectivity through their runtime tunnel unless an interrupted migration still needs recovery (#71865).
      if (
        ((target && !allowsDirectSshRelay(target)) ||
          managedStatus?.kind === 'managed' ||
          managedStatus?.kind === 'setting-up') &&
        !hasPendingInitialOrcadMigrationForTarget(appUserDataPath(), id)
      ) {
        continue
      }
      sshStatusByTargetId.set(id, state.status)
    }
    return deriveShutdownReconnectFacts(session, {
      isLiveLocalPty: (ptyId) => {
        const pty = this.ptysById.get(ptyId)
        return pty?.connected === true && pty.connectionId === null
      },
      isKnownExited: (ptyId) => this.isPtyKnownExited(ptyId),
      sshStatusByTargetId,
      // The connection list is global: relay sessions in every visible partition name its targets.
      otherPartitions: () => {
        const hostIds = store?.getWorkspaceSessionHostIds?.() ?? []
        const visibleHostIds =
          sshTargets.length > 0
            ? visibleSessionHostIds({ getSshTargets: () => sshTargets }, hostIds)
            : hostIds
        return visibleHostIds.flatMap((hostId) => {
          const other = hostId === partition ? null : store?.getWorkspaceSession?.(hostId)
          return other ? [other] : []
        })
      }
    })
  }
}

import { teammateOfPty } from '../../terminal/records/runtime-terminal-state-records'
import type { TerminalIdentitySource } from '../../terminal/identity/terminal-identity-source'
import type { PtyPaneOf } from '../../terminal/surface/pty-pane-query'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { worktreeIdsEqual } from '#shared/worktree/id'
import type { LayoutApplyReply } from '#shared/workspace-layout/workspace-layout-command-types'
import { recordPtySurface } from '../../terminal/surface/pty-recorded-surface-topology'
import type { WindowLayoutCommand } from '../../terminal/layout/runtime-layout-apply'
import {
  placeUnshownLiveTerminals,
  placeUnshownLiveTerminalsBestEffort,
  type LiveTerminalPlacement,
  type LiveTerminalPlacementPorts
} from '../../terminal/adoption/unshown-live-terminal-placement'
import type { UnknownWorkspaceTerminal } from '../removal/unknown-workspace-terminals'
import { onLocalPtyProviderRebound } from '../../../providers/pty/local-provider-listeners'
import {
  panesBoundToAnotherWorkspace,
  panesBoundToGoneLocalTerminals,
  panesBoundToLiveLocalTerminals
} from '../../terminal/recovery/foreign-pane-bindings'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { getExplicitWorktreeIdSelector } from '../catalog/runtime-worktree-selection'
import { followExportedPaneKeys } from '../../terminal/identity/exported-pane-key-follow'

const FIRST_SURFACE_PLACEMENT_WAIT_MS = 500

type RestoredTerminalPlacementHost = {
  getStore(): RuntimeStore | null
  terminals: TerminalIdentitySource
  paneOf: PtyPaneOf
  /** Whether this host's local terminals survive a restart. */
  keepsLocalTerminals(): boolean
  awaitLocalProviderStartup(): Promise<void> | undefined
  refreshInventory: LiveTerminalPlacementPorts['refreshInventory']
  isStillBinding: LiveTerminalPlacementPorts['isStillBinding']
  applyLayoutCommand(command: WindowLayoutCommand): Promise<LayoutApplyReply>
  setPaneSleeping(paneKey: string, sleeping: boolean): void
  endTerminalsOfRemovedWorkspaces(terminals: readonly UnknownWorkspaceTerminal[]): Promise<void>
}

/** Shows live terminals no saved pane holds, at startup, window load, attach and provider rebind. */
export class RestoredTerminalPlacement {
  private placementRun: Promise<LiveTerminalPlacement> | null = null
  private placementQueued: 'all' | Set<string> | null = null
  private placementPass: {
    run: Promise<LiveTerminalPlacement>
    scope: 'all' | ReadonlySet<string>
  } | null = null
  private stopFollowingProviderRebinds: (() => void) | null = null
  private localPtyProviderStartupAwaiter: (() => Promise<void>) | null = null

  constructor(private readonly host: RestoredTerminalPlacementHost) {}

  setProviderStartupAwaiter(awaiter: (() => Promise<void>) | null): void {
    this.localPtyProviderStartupAwaiter = awaiter
  }

  /** Serialize startup, window, attach and provider-rebind placement; a call during a pass queues another so late terminals are included. Optional workspace scope supports sweeps. */
  place(worktreeId?: string): Promise<LiveTerminalPlacement> {
    this.stopFollowingProviderRebinds ??= onLocalPtyProviderRebound(
      () =>
        void placeUnshownLiveTerminalsBestEffort({ placeUnshownLiveTerminals: () => this.place() })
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
        this.placementPass = { run: this.placeOnce(scope), scope }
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
  async placeOf(worktreeSelector: string): Promise<void> {
    const worktreeId = getExplicitWorktreeIdSelector(worktreeSelector)
    if (!worktreeId) {
      return
    }
    try {
      await this.place(worktreeId)
    } catch (error) {
      console.warn('[layout] showing live terminals failed:', error)
    }
  }

  /** First-surface creation waits for the current applicable pass, excluding queued passes. Cap at FIRST_SURFACE_PLACEMENT_WAIT_MS; slower placement may leave an extra tab. */
  settledFor(command: WindowLayoutCommand): Promise<unknown> | null {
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

  private async placeOnce(scope: 'all' | ReadonlySet<string>): Promise<LiveTerminalPlacement> {
    // A sweep's pass leaves other workspaces, and their panes, as they are.
    if (scope === 'all') {
      await this.unbindPanesFromOtherWorkspacesTerminals()
    }
    // Wait for local provider startup before concluding this host lacks persistent local PTYs.
    if (!this.host.keepsLocalTerminals()) {
      const startup =
        this.localPtyProviderStartupAwaiter?.() ?? this.host.awaitLocalProviderStartup()
      await startup?.catch(() => {})
    }
    // A host that keeps no local terminals across restarts has none to find.
    if (!this.host.keepsLocalTerminals()) {
      if (scope === 'all') {
        this.markDeadBoundPanesSleeping()
      }
      return { placed: [], declined: [], unknownWorkspace: [] }
    }
    let censusRead = false
    const placement = await placeUnshownLiveTerminals({
      refreshInventory: async () => {
        const inventory = await this.host.refreshInventory()
        censusRead = inventory !== null
        return inventory
      },
      // A teammate's terminal comes back in their own list, never as a tab of the host's window.
      ptys: () =>
        [...this.host.terminals.ptys.values()].filter(
          (pty) =>
            !teammateOfPty(pty) &&
            (scope === 'all' ||
              [...scope].some((worktreeId) => worktreeIdsEqual(worktreeId, pty.worktreeId)))
        ),
      paneOf: (pty) => this.host.paneOf(pty),
      // Window spawns hold the workspace lock through pane recording; pending registration also reserves its binding.
      isStillBinding: (pty) => this.host.isStillBinding(pty),
      hostIds: () => this.host.getStore()?.getWorkspaceSessionHostIds() ?? [],
      session: (hostId) => this.host.getStore()?.getWorkspaceSession(hostId),
      apply: (command) => this.host.applyLayoutCommand(command),
      recordPane: (ptyId, paneKey) => {
        const pty = this.host.terminals.ptys.get(ptyId)
        const pane = parsePaneKey(paneKey)
        if (pty && pane) {
          recordPtySurface(this.host.terminals, pty)
          followExportedPaneKeys(
            this.host.terminals.ptys.values(),
            (record) => this.host.paneOf(record).paneKey
          )
        }
      }
    })
    // Only a census that answered proves a terminal gone; an unread one leaves panes as they are.
    if (censusRead && scope === 'all') {
      this.reconcileLocalBoundPaneSleepStatuses()
      if (placement.unknownWorkspace.length > 0) {
        // Not awaited: it lists with Git, and first surfaces wait for this pass.
        void this.host.endTerminalsOfRemovedWorkspaces(placement.unknownWorkspace)
      }
    }
    return placement
  }

  private markDeadBoundPanesSleeping(): void {
    const session = this.host.getStore()?.getWorkspaceSession(LOCAL_EXECUTION_HOST_ID)
    for (const paneKey of session
      ? panesBoundToGoneLocalTerminals(
          session,
          (ptyId) => this.host.terminals.ptys.get(ptyId)?.connected === true
        )
      : []) {
      this.host.setPaneSleeping(paneKey, true)
    }
  }

  private reconcileLocalBoundPaneSleepStatuses(): void {
    const session = this.host.getStore()?.getWorkspaceSession(LOCAL_EXECUTION_HOST_ID)
    if (!session) {
      return
    }
    const isLive = (ptyId: string): boolean =>
      this.host.terminals.ptys.get(ptyId)?.connected === true
    for (const paneKey of panesBoundToLiveLocalTerminals(session, isLive)) {
      this.host.setPaneSleeping(paneKey, false)
    }
    for (const paneKey of panesBoundToGoneLocalTerminals(session, isLive)) {
      this.host.setPaneSleeping(paneKey, true)
    }
  }

  /** A pane bound to a terminal another workspace owns starts fresh; that terminal is placed home. */
  private async unbindPanesFromOtherWorkspacesTerminals(): Promise<void> {
    const store = this.host.getStore()
    for (const hostId of store?.getWorkspaceSessionHostIds() ?? []) {
      const session = store?.getWorkspaceSession(hostId)
      for (const binding of session ? panesBoundToAnotherWorkspace(session) : []) {
        const { worktreeId, ...pane } = binding
        await this.host
          .applyLayoutCommand({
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
}

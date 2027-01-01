// Main writes and starts its owned splits under the proposed pane id; every view attaches to that terminal.
import { mainOwnsTabLayout } from './main-owned-tab-layout'
import { applyRemoteViewerLaunchEnv } from './remote-viewer-launch-env'
import { isTerminalLeafId, makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { randomUUID } from 'node:crypto'
import { parseExecutionHostId } from '#shared/execution-host/execution-host'
import { spawnInAdmittedPane } from './runtime-pane-admission'
import { teammateTerminalStart } from '../../session-tabs/person/teammate-workspace-surfaces'
import { runtimeSplitPlacement } from '../layout/runtime-terminal-spawn-placement'
import { physicalWorkspaceOf } from '#shared/workspace/identity/person-workspace-key'
import { recordFreshLaunch } from './launch-evidence'
import { customCliAgentIdFromEnv } from '#shared/agent-launch/custom-cli-agents'
import { awaitTerminalLaunchPaint } from '../input/terminal-command-paint-record'
import { recordPtySurface } from '../surface/pty-recorded-surface-topology'
import { paneStartFailure } from '../surface/pane-start-statuses'
import { collectLeafIds } from '#shared/workspace-layout/terminal-topology/terminal-pane-layout-tree'
import type { TerminalCreateOptions } from './terminal-create-options'
import type { PtyGridSize } from '../../../pty/pane/pty-first-size'
import type { RuntimePtyController } from '../lifecycle/runtime-pty-controller-contract'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { ResolveTerminalLaunchScope } from './terminal-workspace-launch-target'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import type { WorkspaceSessionPartitionId } from '#shared/workspace-session/teammate-homes-session-partition'
import type { WindowLayoutCommand } from '../layout/runtime-layout-apply'
import type { LayoutApplyReply } from '#shared/workspace-layout/workspace-layout-command-types'
import type { TerminalStarts } from './terminal-starts'
import type { RuntimeTerminalSplit } from '#shared/terminal/runtime/runtime-terminal-contracts'
import type { TerminalWorkspaceLaunchScope } from '../../orchestration/terminal-authority/structured-sessions/runtime-legacy-worker-terminal-recovery-types'

// Allows a cold macOS lsof; past it the split starts in its fallback cwd.
const SPLIT_CWD_LOOKUP_MS = 1000

type SplitPaneSource = { worktreeId: string; tabId: string; leafId: string }

type SplitPaneInMainOptions = Pick<TerminalCreateOptions, 'terminalImageViewerSupported'> & {
  direction: 'horizontal' | 'vertical'
  /** The caller's id for the new pane; main refuses one another pane holds. */
  newLeafId?: string
  cwd?: string
  /** Without `cwd`: start in the source pane's live cwd, read after the pane shows, else `fallback`. */
  inheritCwd?: { ptyId?: string | null; fallback?: string }
  initialSize?: PtyGridSize
  equalize?: boolean
  command?: string
  env?: Record<string, string>
  envToDelete?: string[]
  /** False for a split no one asked to see (an agent team's); phones keep their active tab. */
  activate?: boolean
  /** The window's own split keeps a pane whose start failed, showing why, as its spawn did. */
  keepPaneOnStartFailure?: boolean
  /** The user's own act (a CLI or window split); without it a stopped WSL distro holds the start. */
  wslUserAct?: true
  /** The new terminal's handle, drawn by a caller that must know it before the process starts. */
  preAllocatedHandle?: string
}

type MainPaneSplitsHost = {
  getPtyController(): RuntimePtyController | null
  getStore(): RuntimeStore | null
  resolveLaunchScope: ResolveTerminalLaunchScope
  createHandle(): string
  getWorkspaceSession(worktreeId: string): WorkspaceSessionState | null
  getSessionHostIdsForTab(worktreeId: string, tabId: string): readonly WorkspaceSessionPartitionId[]
  applyLayoutCommand(command: WindowLayoutCommand): Promise<LayoutApplyReply>
}

/** Splits a pane in a tab whose layout main owns. */
export class MainPaneSplits {
  constructor(
    private readonly host: MainPaneSplitsHost,
    private readonly starts: TerminalStarts
  ) {}

  /** Whether main's layout holds the tab, so main writes and starts its splits. */
  ownsTabLayout(worktreeId: string, tabId: string): boolean {
    return mainOwnsTabLayout(this.host.getSessionHostIdsForTab(worktreeId, tabId))
  }

  /** `terminal.split` from a view that names its pane: main writes the split and starts it. */
  async splitNamed(
    source: SplitPaneSource,
    opts: SplitPaneInMainOptions
  ): Promise<RuntimeTerminalSplit> {
    if (!this.ownsTabLayout(source.worktreeId, source.tabId)) {
      // The window then splits it as before (a paired server's tab).
      throw new Error('host_not_owned')
    }
    return this.split(source, applyRemoteViewerLaunchEnv(opts, opts.terminalImageViewerSupported))
  }

  async split(
    source: SplitPaneSource,
    opts: SplitPaneInMainOptions
  ): Promise<RuntimeTerminalSplit> {
    const leafId =
      opts.newLeafId && isTerminalLeafId(opts.newLeafId) ? opts.newLeafId : randomUUID()
    // A named pane id another pane holds is refused: the start must not land in a live pane.
    if (opts.newLeafId && this.holdsLeaf(source.worktreeId, leafId)) {
      throw new Error('pane_exists')
    }
    const controller = this.host.getPtyController()
    if (!controller?.spawn) {
      return this.keepSplitThatCannotStart(source, opts, new Error('runtime_unavailable'))
    }
    // Written into its parent's partition; the terminal runs where the workspace launches, as before.
    const tabHost = parseExecutionHostId(
      this.host.getSessionHostIdsForTab(source.worktreeId, source.tabId)[0]
    )
    const connectionId = tabHost?.kind === 'ssh' ? tabHost.targetId : null
    const preAllocatedHandle = opts.preAllocatedHandle ?? this.host.createHandle()
    const launch: { workspace?: TerminalWorkspaceLaunchScope } = {}
    // Main writes the pane, and its frame draws it starting, before the slow launch and cwd lookups.
    const launchStart = this.starts.launchRecords.startNow()
    const result = await spawnInAdmittedPane(this.host.getStore(), controller, {
      ...this.starts.inputs.firstPaneSize({
        workspaceId: source.worktreeId,
        tabId: source.tabId,
        leafId,
        initialSize: opts.initialSize
      }),
      command: opts.command,
      commandDelivery: 'provider',
      envToDelete: opts.envToDelete,
      ...(opts.wslUserAct ? { wslUserAct: true } : {}),
      connectionId,
      worktreeId: source.worktreeId,
      ...teammateTerminalStart(source.worktreeId),
      preAllocatedHandle,
      tabId: source.tabId,
      leafId,
      persistHostSessionBinding: true,
      equalize: opts.equalize,
      placement: runtimeSplitPlacement(source.leafId, opts.direction),
      ...this.starts.paneStarts.spawnArgs(
        opts.keepPaneOnStartFailure ? { keepPaneOnStartFailure: true } : {}
      ),
      afterAdmission: async () => {
        // A teammate's pane splits in their own workspace (`source.worktreeId`) and runs in its Home.
        const workspace = await this.host.resolveLaunchScope(
          `id:${physicalWorkspaceOf(source.worktreeId)}`,
          undefined,
          { wslUserAct: opts.wslUserAct === true }
        )
        launch.workspace = workspace
        const cwd = opts.cwd ?? (await this.inheritedSplitCwd(source, opts.inheritCwd))
        await this.starts.launches.checkFreshStart(workspace, cwd || workspace.path, source.tabId, {
          command: opts.command
        })
        return {
          cwd: cwd || workspace.path,
          env: this.starts.inputs.splitEnv(workspace, opts.env),
          worktreeId: source.worktreeId,
          connectionId: workspace.connectionId,
          resolvedWorkspace: workspace
        }
      }
    })
    const { workspace } = launch
    if (!workspace) {
      throw new Error('terminal_exited')
    }
    this.starts.spawned.bind(result, preAllocatedHandle, source.worktreeId, workspace.connectionId)
    const createdPty = this.starts.spawned.record(result.id)
    if (!createdPty) {
      throw new Error('terminal_exited')
    }
    if (!result.isReattach) {
      recordFreshLaunch(createdPty)
      this.starts.launchRecords.recordCustomCli(
        createdPty,
        customCliAgentIdFromEnv(opts.env),
        launchStart
      )
      awaitTerminalLaunchPaint(createdPty, opts.command)
    }
    recordPtySurface(this.starts.identity, createdPty)
    this.starts.sessionTabs.publish(source.worktreeId, createdPty, {
      tabId: source.tabId,
      leafId,
      title: null,
      activate: opts.activate !== false,
      split: { splitFromLeafId: source.leafId, direction: opts.direction, equalize: opts.equalize }
    })
    return {
      handle: this.starts.spawned.issueHandle(createdPty),
      tabId: source.tabId,
      paneRuntimeId: -1,
      leafId
    }
  }

  /** A window split whose start fails before main could start it still shows, with why. */
  private async keepSplitThatCannotStart(
    source: SplitPaneSource,
    opts: SplitPaneInMainOptions,
    error: unknown
  ): Promise<never> {
    if (opts.keepPaneOnStartFailure && opts.newLeafId && isTerminalLeafId(opts.newLeafId)) {
      const reply = await this.host
        .applyLayoutCommand({
          type: 'splitPane',
          workspace: source.worktreeId,
          tabId: source.tabId,
          leafId: source.leafId,
          direction: opts.direction,
          equalize: opts.equalize,
          newLeafId: opts.newLeafId
        })
        .catch((writeError: unknown) => {
          // The caller still hears why the start failed, not why showing it did.
          console.warn('[terminal-split] could not keep a split that failed to start:', writeError)
          return null
        })
      if (reply?.ok) {
        this.starts.paneStarts.startStatuses.set(
          makePaneKey(source.tabId, opts.newLeafId),
          paneStartFailure(error)
        )
      }
    }
    throw error
  }

  /** The source pane's live cwd; empty when unknown. Bounded so a slow lookup cannot hold the start. */
  private async inheritedSplitCwd(
    source: SplitPaneSource,
    inherit: SplitPaneInMainOptions['inheritCwd']
  ): Promise<string | undefined> {
    if (!inherit) {
      return undefined
    }
    const ptyId =
      inherit.ptyId ??
      this.host.getWorkspaceSession(source.worktreeId)?.terminalLayoutsByTabId?.[source.tabId]
        ?.ptyIdsByLeafId?.[source.leafId]
    if (!ptyId) {
      return inherit.fallback
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    const live = await Promise.race([
      this.host
        .getPtyController()
        ?.getCwd?.(ptyId)
        .catch(() => null),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), SPLIT_CWD_LOOKUP_MS)
      })
    ]).finally(() => clearTimeout(timer))
    return live || inherit.fallback
  }

  private holdsLeaf(worktreeId: string, leafId: string): boolean {
    const layouts = this.host.getWorkspaceSession(worktreeId)?.terminalLayoutsByTabId ?? {}
    return Object.values(layouts).some((layout) => collectLeafIds(layout?.root).includes(leafId))
  }
}

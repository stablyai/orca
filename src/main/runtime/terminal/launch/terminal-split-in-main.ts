// Main writes and starts its owned splits under the proposed pane id; every view attaches to that terminal.
import type { TerminalIdentityReadContext } from '../query/terminal-identity-read-context'
import { ClaudeAgentTeamLeads } from '../agent-teams/claude-agent-team-leads'
import { OrcaRuntimeWithSplitPtyBackedTerminal } from './terminal-split-surface'
import type { RuntimeTerminalSplit } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import { mainOwnsTabLayout } from './main-owned-tab-layout'
import { recordPtySurface } from '../surface/pty-recorded-surface-topology'
import { runtimeSplitPlacement } from '../layout/runtime-terminal-spawn-placement'
import { spawnInAdmittedPane } from './runtime-pane-admission'
import type { PtyGridSize } from '../../../pty/pane/pty-first-size'
import { isTerminalLeafId, makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { randomUUID } from 'node:crypto'
import { paneStartFailure } from '../surface/pane-start-statuses'
import { collectLeafIds } from '../../../../shared/workspace-layout/terminal-topology/terminal-pane-layout-tree'
import { recordFreshLaunch } from './launch-evidence'
import { awaitTerminalLaunchPaint } from '../input/terminal-command-paint-record'
import type { TerminalCreateOptions } from './terminal-create-options'
import { applyRemoteViewerLaunchEnv } from './remote-viewer-launch-env'
import { physicalWorkspaceOf } from '../../../../shared/workspace/identity/person-workspace-key'
import { teammateTerminalStart } from '../../session-tabs/person/teammate-workspace-surfaces'
import { parseExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { TerminalWorkspaceLaunchScope } from '../../orchestration/terminal-authority/structured-sessions/runtime-legacy-worker-terminal-recovery-types'

// Allows a cold macOS lsof; past it the split starts in its fallback cwd.
const SPLIT_CWD_LOOKUP_MS = 1000

export type SplitPaneSource = { worktreeId: string; tabId: string; leafId: string }

export type SplitPaneInMainOptions = Pick<TerminalCreateOptions, 'terminalImageViewerSupported'> & {
  direction: 'horizontal' | 'vertical'
  /** The caller's id for the new pane; main refuses one another pane holds. */
  newLeafId?: string
  cwd?: string
  /** Without `cwd`: start in the source pane's live cwd, read after the pane shows, else `fallback`. */
  inheritCwd?: { ptyId?: string | null; fallback?: string }
  initialSize?: PtyGridSize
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

export abstract class OrcaRuntimeWithSplitPaneInMain extends OrcaRuntimeWithSplitPtyBackedTerminal {
  abstract getTerminalHandleForPaneKey(
    paneKey: string,
    context?: TerminalIdentityReadContext
  ): string | null

  readonly claudeAgentTeamLeads = new ClaudeAgentTeamLeads(
    this.claudeAgentTeams,
    {
      getHandleForPaneKey: (paneKey) => this.getTerminalHandleForPaneKey(paneKey),
      getHandleRecord: (handle) => this.handles.get(handle),
      getLivePty: (handle) => this.getLivePtyForHandle(handle),
      getLiveLeaf: (handle) => this.getLiveLeafForHandle(handle),
      getPty: (ptyId) => this.ptysById.get(ptyId),
      getLivenessVerdict: (ptyId) => this.getPtyLivenessVerdict(ptyId),
      getPrepareAuth: () => this.prepareClaudeAuth
    },
    {
      splitTerminal: (handle, opts) => this.splitTerminal(handle, opts),
      allocateTerminalHandle: () => this.createPreAllocatedTerminalHandle(),
      readTerminal: (handle, opts) => this.readTerminal(handle, opts),
      sendTerminal: (handle, action, options) => this.sendTerminal(handle, action, options),
      focusTerminal: (handle) => this.terminalFocus.focus(handle),
      closeTerminal: (handle) => this.closeTerminal(handle),
      showTerminal: (handle) => this.showTerminal(handle)
    }
  )

  /** Whether main's layout holds the tab, so main writes and starts its splits. */
  protected ownsTabLayout(worktreeId: string, tabId: string): boolean {
    return mainOwnsTabLayout(this.getWorkspaceSessionHostIdsForTab(worktreeId, tabId))
  }

  /** A window split whose start fails before main could start it still shows, with why. */
  private async keepSplitThatCannotStart(
    source: SplitPaneSource,
    opts: SplitPaneInMainOptions,
    error: unknown
  ): Promise<never> {
    if (opts.keepPaneOnStartFailure && opts.newLeafId && isTerminalLeafId(opts.newLeafId)) {
      const reply = await this.applyLayoutCommand({
        type: 'splitPane',
        workspace: source.worktreeId,
        tabId: source.tabId,
        leafId: source.leafId,
        direction: opts.direction,
        newLeafId: opts.newLeafId
      }).catch((writeError: unknown) => {
        // The caller still hears why the start failed, not why showing it did.
        console.warn('[terminal-split] could not keep a split that failed to start:', writeError)
        return null
      })
      if (reply?.ok) {
        this.paneStartStatuses.set(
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
      this.getWorkspaceSessionForWorktree(source.worktreeId)?.terminalLayoutsByTabId?.[source.tabId]
        ?.ptyIdsByLeafId?.[source.leafId]
    if (!ptyId) {
      return inherit.fallback
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    const live = await Promise.race([
      this.ptyController?.getCwd?.(ptyId).catch(() => null),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), SPLIT_CWD_LOOKUP_MS)
      })
    ]).finally(() => clearTimeout(timer))
    return live || inherit.fallback
  }

  private holdsLeaf(worktreeId: string, leafId: string): boolean {
    const layouts = this.getWorkspaceSessionForWorktree(worktreeId)?.terminalLayoutsByTabId ?? {}
    return Object.values(layouts).some((layout) => collectLeafIds(layout?.root).includes(leafId))
  }

  /** `terminal.split` from a view that names its pane: main writes the split and starts it. */
  async splitTerminalPane(
    source: SplitPaneSource,
    opts: SplitPaneInMainOptions
  ): Promise<RuntimeTerminalSplit> {
    if (!this.ownsTabLayout(source.worktreeId, source.tabId)) {
      // The window then splits it as before (a paired server's tab).
      throw new Error('host_not_owned')
    }
    return this.splitPaneInMain(
      source,
      applyRemoteViewerLaunchEnv(opts, opts.terminalImageViewerSupported)
    )
  }

  protected async splitPaneInMain(
    source: SplitPaneSource,
    opts: SplitPaneInMainOptions
  ): Promise<RuntimeTerminalSplit> {
    const leafId =
      opts.newLeafId && isTerminalLeafId(opts.newLeafId) ? opts.newLeafId : randomUUID()
    // A named pane id another pane holds is refused: the start must not land in a live pane.
    if (opts.newLeafId && this.holdsLeaf(source.worktreeId, leafId)) {
      throw new Error('pane_exists')
    }
    const controller = this.ptyController
    if (!controller?.spawn) {
      return this.keepSplitThatCannotStart(source, opts, new Error('runtime_unavailable'))
    }
    // Written into its parent's partition; the terminal runs where the workspace launches, as before.
    const tabHost = parseExecutionHostId(
      this.getWorkspaceSessionHostIdsForTab(source.worktreeId, source.tabId)[0]
    )
    const connectionId = tabHost?.kind === 'ssh' ? tabHost.targetId : null
    const preAllocatedHandle = opts.preAllocatedHandle ?? this.createPreAllocatedTerminalHandle()
    const launch: { workspace?: TerminalWorkspaceLaunchScope } = {}
    // Main writes the pane, and its frame draws it starting, before the slow launch and cwd lookups.
    const result = await spawnInAdmittedPane(this.store, controller, {
      ...this.firstPaneSize({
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
      placement: runtimeSplitPlacement(source.leafId, opts.direction),
      ...this.paneStartStatusArgs(
        opts.keepPaneOnStartFailure ? { keepPaneOnStartFailure: true } : {}
      ),
      afterAdmission: async () => {
        // A teammate's pane splits in their own workspace (`source.worktreeId`) and runs in its Home.
        const workspace = await this.resolveTerminalWorkspaceLaunchScope(
          `id:${physicalWorkspaceOf(source.worktreeId)}`,
          undefined,
          { wslUserAct: opts.wslUserAct === true }
        )
        launch.workspace = workspace
        const cwd = opts.cwd ?? (await this.inheritedSplitCwd(source, opts.inheritCwd))
        await this.checkFreshTerminalStart(workspace, cwd || workspace.path, source.tabId, {
          command: opts.command
        })
        return {
          cwd: cwd || workspace.path,
          env: this.buildTerminalWorkspaceEnv(workspace, {
            ...(workspace.connectionId ? {} : this.accounts.hostLaunchEnvFor(null)),
            ...opts.env
          }),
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
    this.registerPreAllocatedHandleForPty(result.id, preAllocatedHandle)
    if (result.wslDistro) {
      this.preparePtyExecutionContext(result.id, result.wslDistro)
    }
    this.registerPty(result.id, source.worktreeId, workspace.connectionId)
    const createdPty = this.getOrCreatePtyWorktreeRecord(result.id)
    if (!createdPty) {
      throw new Error('terminal_exited')
    }
    if (!result.isReattach) {
      recordFreshLaunch(createdPty)
      awaitTerminalLaunchPaint(createdPty, opts.command)
    }
    recordPtySurface(this.terminalIdentity, createdPty)
    this.ptyBackedSessionTabs.publish(source.worktreeId, createdPty, {
      tabId: source.tabId,
      leafId,
      title: null,
      activate: opts.activate !== false,
      split: { splitFromLeafId: source.leafId, direction: opts.direction }
    })
    return {
      handle: this.issuePtyHandle(createdPty),
      tabId: source.tabId,
      paneRuntimeId: -1,
      leafId
    }
  }
}

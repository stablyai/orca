import type { TerminalIdentityReadContext } from '../query/terminal-identity-read-context'
import { OrcaRuntimeWithSplitPaneInMain } from './terminal-split-in-main'
import { resolveTerminalSessionWorktreeId } from '../../workspaces/catalog/runtime-worktree-path-identity'
import { makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { terminalLayoutContainsLeaf } from '../../../../shared/workspace-session/workspace-session-pane-ownership'
import type {
  AgentTeamsTmuxCompatRequest,
  AgentTeamsTmuxCompatResponse
} from '../agent-teams/claude-agent-teams-types'
import {
  ensureClaudeAgentTeamsShimDir,
  resolveClaudeAgentTeamsShimBin
} from './claude-agent-teams-shim-env'
import {
  prepareClaudeAgentTeamsLeaderLaunch,
  type ClaudeAgentTeamsLeaderLaunchResult
} from './claude-agent-teams-launch-env'
import type { ClaudeRuntimeAuthPreparation } from '../../../claude-accounts/runtime-auth/runtime-auth-types'
import { worktreeIdsEqual } from '../../../../shared/worktree/id'
import { splitPanePendingError } from './terminal-split-retry'
import { TERMINAL_HANDLE_STALE_ERROR } from '../identity/terminal-identity-probe'
import {
  SPLIT_PANE_APPEAR_TIMEOUT_MS,
  SPLIT_PANE_START_TIMEOUT_MS
} from './terminal-split-wait-timeout'

export abstract class OrcaRuntimeWithResolveTerminalSplitSourceAuthority extends OrcaRuntimeWithSplitPaneInMain {
  abstract getTerminalHandleForPaneKey(
    paneKey: string,
    context?: TerminalIdentityReadContext
  ): string | null

  /** A mounted view can drain its exited process after durable retirement removed the binding. */
  hasTerminalPaneView(worktreeId: string, tabId: string, leafId: string): boolean {
    const tab = this.tabs.get(tabId)
    const leaf = this.leaves.get(this.getLeafKey(tabId, leafId))
    return Boolean(
      tab &&
      leaf &&
      worktreeIdsEqual(tab.worktreeId, worktreeId) &&
      worktreeIdsEqual(leaf.worktreeId, worktreeId)
    )
  }

  protected resolveTerminalSplitSourceAuthority(
    worktreeId: string,
    tabId: string,
    leafId: string,
    ptyId: string
  ):
    | {
        persisted: true
        rendererRunsOtherPty: boolean
        persistedWorktreeId: string | null
        persistedIncarnationId: string | null
        liveIncarnationId: string | null
      }
    | {
        persisted: false
        persistedWorktreeId: null
        persistedIncarnationId: null
        liveIncarnationId: string | null
      }
    | null {
    const session = this.getWorkspaceSessionForWorktree(worktreeId)
    const sessionWorktreeId = session ? resolveTerminalSessionWorktreeId(session, worktreeId) : null
    const persistedTab = sessionWorktreeId
      ? session?.tabsByWorktree[sessionWorktreeId]?.find(
          (tab) => tab.id === tabId && worktreeIdsEqual(tab.worktreeId, worktreeId)
        )
      : undefined
    const persistedLayout = session?.terminalLayoutsByTabId?.[tabId]
    const persistedIncarnationId =
      session?.terminalPtyIncarnationsByPaneKey?.[makePaneKey(tabId, leafId)] ?? null
    const liveIncarnationId = this.ptysById.get(ptyId)?.incarnationId ?? null
    if (
      persistedIncarnationId &&
      liveIncarnationId &&
      persistedIncarnationId !== liveIncarnationId
    ) {
      return null
    }
    const persisted = Boolean(
      persistedTab &&
      persistedLayout?.ptyIdsByLeafId?.[leafId] === ptyId &&
      terminalLayoutContainsLeaf(persistedLayout.root, leafId)
    )
    const rendererTab = this.tabs.get(tabId)
    const rendererLeaf = this.leaves.get(this.getLeafKey(tabId, leafId))
    // A mounted pane can publish before its PTY binds; persisted identity fences that gap.
    const rendererMounted = Boolean(
      rendererTab &&
      rendererLeaf &&
      worktreeIdsEqual(rendererTab.worktreeId, worktreeId) &&
      worktreeIdsEqual(rendererLeaf.worktreeId, worktreeId) &&
      (rendererLeaf.ptyId === ptyId || (persisted && rendererLeaf.ptyId === null))
    )
    // Only a contradiction is trusted: the window's graph lags, so an unlisted pane proves nothing.
    const rendererRunsOtherPty = Boolean(rendererLeaf?.ptyId && rendererLeaf.ptyId !== ptyId)
    if (persisted && persistedLayout) {
      return {
        persisted: true,
        rendererRunsOtherPty,
        persistedWorktreeId: sessionWorktreeId,
        persistedIncarnationId,
        liveIncarnationId
      }
    }
    // Why: renderer adoption can precede graph sync; this path still requires reveal success before commit.
    const projected = [...this.mobileSessionTabsByWorktree.entries()].some(
      ([candidateWorktreeId, snapshot]) =>
        worktreeIdsEqual(candidateWorktreeId, worktreeId) &&
        snapshot.tabs.some(
          (tab) =>
            tab.type === 'terminal' &&
            tab.parentTabId === tabId &&
            tab.leafId === leafId &&
            (tab.ptyId === ptyId || tab.parentLayout?.ptyIdsByLeafId?.[leafId] === ptyId)
        )
    )
    if (!rendererMounted && !projected) {
      return null
    }
    return {
      persisted: false,
      persistedWorktreeId: null,
      persistedIncarnationId: null,
      liveIncarnationId
    }
  }

  async handleAgentTeamsTmuxCompat(
    request: AgentTeamsTmuxCompatRequest,
    signal?: AbortSignal
  ): Promise<AgentTeamsTmuxCompatResponse> {
    return await this.claudeAgentTeams.handleTmuxCompat(
      request,
      {
        splitTerminal: (handle, opts) => this.splitTerminal(handle, opts),
        allocateTerminalHandle: () => this.createPreAllocatedTerminalHandle(),
        readTerminal: (handle, opts) => this.readTerminal(handle, opts),
        sendTerminal: (handle, action, options) => this.sendTerminal(handle, action, options),
        focusTerminal: (handle) => this.focusTerminal(handle),
        closeTerminal: (handle) => this.closeTerminal(handle),
        showTerminal: (handle) => this.showTerminal(handle),
        probeTerminalSource: (handle) => {
          const livePty = this.getLivePtyForHandle(handle)
          if (livePty) {
            if (livePty.pty.connected) {
              return 'live'
            }
            return this.getPtyLivenessVerdict(livePty.pty.ptyId)?.status === 'exited'
              ? 'exited'
              : 'unavailable'
          }
          const retainedPtyId = this.handles.get(handle)?.ptyId
          if (retainedPtyId && this.getPtyLivenessVerdict(retainedPtyId)?.status === 'exited') {
            return 'exited'
          }
          try {
            this.getLiveLeafForHandle(handle)
            return 'live'
          } catch (error) {
            return error instanceof Error && error.message === TERMINAL_HANDLE_STALE_ERROR
              ? 'unavailable'
              : 'live'
          }
        }
      },
      signal
    )
  }

  async prepareClaudeAgentTeamsLeader(
    args: {
      paneKey: string
      admit?: (ptyId: string) => Promise<void>
      baseEnv?: Record<string, string>
      env?: Record<string, string>
      prepareAuth?: boolean
      includeHostLaunchSettings?: boolean
    },
    includeHostLaunchSettings = args.includeHostLaunchSettings
  ): Promise<ClaudeAgentTeamsLeaderLaunchResult> {
    const handle = this.getTerminalHandleForPaneKey(args.paneKey)
    if (!handle) {
      throw new Error('claude_agent_teams_requires_orca_terminal')
    }
    const livePtyId = () => {
      const id =
        this.getLivePtyForHandle(handle)?.pty.ptyId ?? this.getLiveLeafForHandle(handle).leaf.ptyId
      return id && this.getPtyLivenessVerdict(id)?.status !== 'exited' ? id : null
    }
    const ptyId = livePtyId()
    if (!ptyId) {
      throw new Error(TERMINAL_HANDLE_STALE_ERROR)
    }
    const incarnation = this.ptysById.get(ptyId)?.incarnationId
    await args.admit?.(ptyId)
    return await this.prepareClaudeAgentTeamsLeaderForHandle({
      handle,
      checkLeader: () => {
        if (
          this.getTerminalHandleForPaneKey(args.paneKey) !== handle ||
          livePtyId() !== ptyId ||
          this.ptysById.get(ptyId)?.incarnationId !== incarnation
        ) {
          throw new Error(TERMINAL_HANDLE_STALE_ERROR)
        }
      },
      baseEnv: args.baseEnv ?? args.env,
      prepareAuth: args.prepareAuth,
      includeHostLaunchSettings
    })
  }

  async prepareClaudeAgentTeamsLeaderForHandle(args: {
    handle: string
    checkLeader?: () => void
    baseEnv?: Record<string, string>
    launchAgentEnv?: Readonly<Record<string, string>>
    prepareAuth?: boolean
    includeHostLaunchSettings?: boolean
  }): Promise<ClaudeAgentTeamsLeaderLaunchResult> {
    const prepared = await prepareClaudeAgentTeamsLeaderLaunch({
      baseEnv: args.baseEnv,
      launchAgentEnv: args.launchAgentEnv,
      settings: args.prepareAuth ? this.store?.getSettings() : undefined,
      includeHostLaunchSettings: args.includeHostLaunchSettings,
      prepareAuth:
        args.prepareAuth && this.prepareClaudeAuth ? () => this.prepareClaudeAuth!() : undefined
    })
    const shimDir = await ensureClaudeAgentTeamsShimDir()
    const shimBin = resolveClaudeAgentTeamsShimBin(prepared.baseEnv)
    args.checkLeader?.()
    const launch = this.claudeAgentTeams.createLaunchEnv({
      leaderHandle: args.handle,
      baseEnv: prepared.baseEnv,
      shimDir,
      shimBin,
      extraEnv: prepared.extraEnv,
      ...(Object.keys(prepared.teamOnlyEnv).length > 0
        ? { teamOnlyEnv: prepared.teamOnlyEnv }
        : {}),
      envToDelete: prepared.envToDelete
    })
    return {
      env: launch.env,
      envToDelete: prepared.envToDelete,
      ...(prepared.commandOverride ? prepared.commandOverride : {})
    }
  }

  shareClaudeAgentTeamsLeadMcpEnv(
    leadEnv: Readonly<Record<string, string>>,
    claudeAuth?: Pick<ClaudeRuntimeAuthPreparation, 'envPatch' | 'provenance'> | null
  ): void {
    this.claudeAgentTeams.shareLeadMcpRelayEnv(leadEnv, claudeAuth)
  }

  // Why: a leader handle that never binds to a PTY (lost pane race) has no exit
  // or close path to evict its team, so the abandoning caller must release it.
  releaseClaudeAgentTeamsLeaderForHandle(handle: string): void {
    this.claudeAgentTeams.removeTeamForLeaderHandle(handle)
  }

  /** Give panes one deadline to appear and a longer deadline to bind once starting; never infer closure from absence. */
  protected waitForLeafInTab(
    tabId: string,
    leafId: string,
    timeouts: { appearMs?: number; startMs?: number } = {}
  ): Promise<string> {
    const appearMs = timeouts.appearMs ?? SPLIT_PANE_APPEAR_TIMEOUT_MS
    const startMs = Math.max(appearMs, timeouts.startMs ?? SPLIT_PANE_START_TIMEOUT_MS)
    const listedLeaf = () => this.leaves.get(this.getLeafKey(tabId, leafId))
    const tryResolve = (): string | null => {
      const leaf = listedLeaf()
      return leaf?.ptyId !== null && leaf?.ptyId !== undefined ? this.issueHandle(leaf) : null
    }

    const existing = tryResolve()
    if (existing) {
      return Promise.resolve(existing)
    }

    return new Promise<string>((resolve, reject) => {
      const stopWatching = (): void => {
        clearTimeout(timer)
        const idx = this.graphSyncCallbacks.indexOf(check)
        if (idx !== -1) {
          this.graphSyncCallbacks.splice(idx, 1)
        }
      }
      // Absence never proves a close: an unbound pane leaves the graph while it remounts.
      const giveUp = (): void => {
        stopWatching()
        reject(splitPanePendingError(tabId, leafId))
      }
      let timer = setTimeout(() => {
        if (listedLeaf()) {
          timer = setTimeout(giveUp, startMs - appearMs)
        } else {
          giveUp()
        }
      }, appearMs)

      const check = (): void => {
        const handle = tryResolve()
        if (handle) {
          stopWatching()
          resolve(handle)
        }
      }
      this.graphSyncCallbacks.push(check)
      check()
    })
  }
}

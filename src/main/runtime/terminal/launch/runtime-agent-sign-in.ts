import {
  AgentSignInPanes,
  type AgentSignInCompleted
} from '../../../agent-sign-in/agent-sign-in-panes'
import type { AgentSignInRequest } from '../../../../shared/agent-session/lifecycle/launch/agent-sign-in-contract'
import { freshProgramSpawnOwner } from '../../../daemon/providers/lifecycle/daemon-program-spawn-owner'
import { mintPtySessionId } from '../../../daemon/sessions/pty-session-id'
import { parseWslPath } from '../../../wsl/filesystem/unc-path-access'
import { OrcaRuntimeWithRelayHostNotices } from '../../construction/orca-runtime-relay-host-notices'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import type { PtySpawnResult } from '../../../providers/pty/spawn-result'

/** Sign-in panes: one host-owned login per agent and account, run as that agent's chat runs. */
export abstract class OrcaRuntimeWithAgentSignIn extends OrcaRuntimeWithRelayHostNotices {
  private agentSignInPanes: AgentSignInPanes | null = null

  private signInPanes(): AgentSignInPanes {
    this.agentSignInPanes ??= new AgentSignInPanes({
      resolveWorkspace: async (selector) => {
        const scope = await this.resolveTerminalWorkspaceLaunchScope(selector)
        return {
          id: scope.id,
          // An SSH or WSL workspace's terminal runs elsewhere (or under another account route),
          // so it keeps the typed command.
          runsProgramsHere:
            scope.connectionId === null &&
            parseWslPath(scope.path) === null &&
            !process.env.WSL_DISTRO_NAME
        }
      },
      programSpawnOwner: freshProgramSpawnOwner,
      getSettings: () => this.requireStore().getSettings(),
      resolveAccountHome: (agent) => this.resolveStructuredAgentAccountHome(agent),
      mintPtyId: (worktreeId) => mintPtySessionId(worktreeId),
      startProgramPane: async (input) => {
        const created = await this.createTerminal(`id:${input.worktreeId}`, {
          program: input.program,
          env: input.env,
          envToDelete: input.envToDelete,
          title: input.title,
          tabId: input.tabId,
          leafId: input.leafId,
          sessionId: input.ptyId,
          isNewSession: true,
          viewMode: 'terminal',
          presentation: input.focused ? 'focused' : 'background',
          wslUserAct: true,
          ...(input.targetGroupId ? { targetGroupId: input.targetGroupId } : {})
        })
        const incarnationId = created.incarnationId ?? null
        if (created.completedProgram) {
          // Its exit came before its pane registered; replay it now that the pane is known.
          void this.onPtyExit(
            input.ptyId,
            created.completedProgram.exitCode,
            incarnationId ?? undefined,
            {
              providerExitObserved: true
            }
          )
        }
        return { tabId: created.tabId ?? input.tabId, incarnationId }
      },
      revealPane: async (pane, focused) => {
        await this.notifier?.revealTerminalSession?.(pane.worktreeId, {
          ptyId: pane.ptyId,
          title: pane.title,
          tabId: pane.tabId,
          leafId: pane.leafId,
          viewMode: 'terminal',
          activate: focused,
          presentation: focused ? 'focused' : 'background',
          programPane: true
        })
      },
      paneExists: (pane) => this.signInPaneOpen(pane),
      holdModelThroughExit: (ptyId) => this.holdHeadlessTerminalThroughExit(ptyId),
      observeExit: (ptyId, onExit) => {
        this.programPaneExitObservers.set(ptyId, onExit)
        return () => {
          if (this.programPaneExitObservers.get(ptyId) === onExit) {
            this.programPaneExitObservers.delete(ptyId)
          }
        }
      },
      refreshAccountStatus: (agent, accountHome) =>
        this.refreshSignedInAccountStatus(agent, accountHome),
      readModel: async (ptyId, scrollbackRows) => {
        const screen = await this.serializeHeadlessTerminalBuffer(ptyId, {
          scrollbackRows,
          includeEmpty: true
        })
        return screen ? { data: screen.data, cols: screen.cols, rows: screen.rows } : null
      }
    })
    return this.agentSignInPanes
  }

  /** Claude and Codex read their selected account's usage, which reports its sign-in state; one
   *  read follows a login that landed in that account. Other agents expose no status read. */
  private refreshSignedInAccountStatus(agent: string, accountHome: string | null): void {
    if ((agent !== 'claude' && agent !== 'codex') || !accountHome) {
      return
    }
    const rateLimits = this.accounts.usageRateLimits()
    const reading = rateLimits?.usageReadingAccount(agent)
    if (
      reading &&
      normalizeRuntimePathForComparison(reading.home) ===
        normalizeRuntimePathForComparison(accountHome)
    ) {
      rateLimits?.requestUsageReading(agent)
    }
  }

  private signInPaneOpen(pane: {
    worktreeId: string
    tabId: string
    leafId: string
    ptyId: string
  }): boolean {
    const { worktreeId, tabId, leafId, ptyId } = pane
    if (this.ptysById.get(ptyId)?.connected === true) {
      return true
    }
    const bound = this.leaves.get(this.getLeafKey(tabId, leafId))?.ptyId
    if (bound !== undefined && bound !== null && bound !== ptyId) {
      return false
    }
    const windowTabs = this.getWorkspaceSessionForWorktree(worktreeId)?.tabsByWorktree?.[worktreeId]
    const phoneTabs = this.mobileSessionTabsByWorktree.get(worktreeId)?.tabs
    return (
      windowTabs?.some((tab) => tab.id === tabId) === true ||
      phoneTabs?.some((tab) => tab.type === 'terminal' && tab.parentTabId === tabId) === true
    )
  }

  /** Sign in to an agent as its native chat launches it, in one host-owned pane per account. */
  signInAgent(
    selector: string,
    request: AgentSignInRequest,
    caller: { clientId?: string; signal?: AbortSignal; focused: boolean }
  ) {
    return this.signInPanes().signIn(selector, request, caller)
  }

  /** A finished sign-in pane's last screen and exit code, or null. */
  agentSignInCompletedOutput(ptyId: string): AgentSignInCompleted | null {
    return this.agentSignInPanes?.completedOutput(ptyId) ?? null
  }

  /** As above, waiting for an exit's capture already underway. */
  async settledAgentSignInOutput(ptyId: string): Promise<AgentSignInCompleted | null> {
    return (await this.agentSignInPanes?.settledCompletedOutput(ptyId)) ?? null
  }

  // A finished program pane registers so its pane and phone tab exist; its exit is replayed after.
  protected override assertCreatedPtyRegistrationAllowed(result: PtySpawnResult): void {
    if (!result.programCompleted) {
      super.assertCreatedPtyRegistrationAllowed(result)
    }
  }

  protected override keepsPaneAfterExit(ptyId: string): boolean {
    return this.agentSignInPanes?.ownsPane(ptyId) === true
  }
}

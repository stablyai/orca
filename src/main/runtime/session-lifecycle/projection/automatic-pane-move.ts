import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { AgentProviderSessionMetadata } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { AgentPhase } from '../../../../shared/agent-status/lifecycle/agent-transitions'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import {
  claudeLaunchAccountId,
  type ClaudeHostFolders
} from '../../../../shared/agent-accounts/claude/claude-pane-account-folder'
import type { ClaudeManagedAccount } from '../../../../shared/agent-accounts/managed-account-types'
import { AGY_HOST_SELECTION } from '../../../antigravity/agy-account-selection'
import { agyTerminalIsForeign } from '../../../antigravity/agy-terminal-authority'
import type {
  AutomaticSwitchProvider,
  AutomaticSwitchTerminalAdapter,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type { RuntimePtyController } from '../../terminal/lifecycle/runtime-pty-controller-contract'
import { readAgentPaneForeground } from './agent-pane-foreground-read'
import { resolveHostClaudePaneFolder } from './claude-host-account-switch'
import type { AgentPaneRestartResult } from './restart-agent-pane-in-place'

type PaneRecord = { pty: RuntimePtyWorktreeRecord; session: AgentProviderSessionMetadata | null }
type RestartedClaudeEntry = {
  session: AgentProviderSessionMetadata
  accountId: string | null | undefined
}
type AgyNote = { account: string; conversationId: string | null; exit: () => void }

export type AutomaticPaneMoveDeps = {
  isSwitchingEnabled: () => boolean
  phaseOf: (paneKey: string) => AgentPhase
  restartRefusalBeforeStop: (pty: RuntimePtyWorktreeRecord) => string | null
  restartAgentPaneInPlace: (
    ptyId: string,
    session: { agent: TuiAgent; providerSession: AgentProviderSessionMetadata | null },
    stillCurrent: () => boolean | Promise<boolean>,
    beforeStop: (current: RuntimePtyWorktreeRecord) => boolean
  ) => Promise<AgentPaneRestartResult>
}

export type AutomaticTerminalRuntime = {
  readonly ptysById: ReadonlyMap<string, RuntimePtyWorktreeRecord>
  readonly ptyController: () => RuntimePtyController | null
  readonly restartedClaudePanes: Map<string, RestartedClaudeEntry>
  readonly agyTerminalNotes: Map<string, AgyNote>
  readonly agyPanePlans: () => Promise<unknown>
  readonly handleByPtyId: ReadonlyMap<string, string>
  readonly claudeAgentTeams: { holdsHandle(handle: string): boolean }
  readonly accounts: {
    getClaudeAccountsSnapshot(): ClaudeHostFolders & { activeAccountId: string | null }
  }
  readonly store: () =>
    | { getSettings(): { claudeManagedAccounts?: readonly ClaudeManagedAccount[] } }
    | undefined
  isReattachedPty(pty: RuntimePtyWorktreeRecord): boolean
  paneOfPty(pty: RuntimePtyWorktreeRecord | undefined): { paneKey: string | null }
  listClaudePanes(): readonly PaneRecord[]
  claudePaneOf(pty: RuntimePtyWorktreeRecord): PaneRecord | null
  getAgentStatusRowsForPane(paneKey: string): readonly AgentStatusIpcPayload[]
  agyTerminalOf(pty: RuntimePtyWorktreeRecord): PaneRecord | null
  agyInFront(ptyId: string): Promise<boolean | 'unchecked' | 'team'>
  forgetAgyInvocation(ptyId: string): void
}

export function isAgentPaneIdlePhase(phase: AgentPhase): boolean {
  return phase === 'rest' || phase === 'done'
}

export function createClaudeAutomaticTerminalAdapter(
  rt: AutomaticTerminalRuntime
): AutomaticSwitchTerminalAdapter {
  const isTeam = (ptyId: string) => {
    const handle = rt.handleByPtyId.get(ptyId)
    return handle !== undefined && rt.claudeAgentTeams.holdsHandle(handle)
  }
  return {
    agents: ['claude'],
    resumes: true,
    hostAccount: () => {
      const host = rt.accounts.getClaudeAccountsSnapshot()
      return claudeLaunchAccountId(host, host.activeAccountId)
    },
    panes: async () =>
      rt.listClaudePanes().flatMap((pane) => {
        const paneKey = rt.paneOfPty(pane.pty).paneKey
        if (!paneKey) {
          return []
        }
        const cannotFollow = !pane.session || isTeam(pane.pty.ptyId)
        return [
          {
            agent: 'claude',
            pty: pane.pty,
            paneKey,
            session: pane.session,
            ...(cannotFollow ? { cannotFollow: true } : {})
          }
        ]
      }),
    paneAccount: (pane) => {
      const restarted = rt.restartedClaudePanes.get(pane.pty.ptyId)
      if (restarted) {
        return restarted.accountId
      }
      const row = rt.getAgentStatusRowsForPane(pane.paneKey).find((c) => c.agentType === 'claude')
      // A launch-seeded row without a restart note repeats the old transcript folder.
      if (row?.providerSessionOnly) {
        return undefined
      }
      const folder = resolveHostClaudePaneFolder(
        undefined,
        pane.session?.transcriptPath,
        rt.store()?.getSettings().claudeManagedAccounts ?? [],
        rt.accounts.getClaudeAccountsSnapshot(),
        process.platform
      )
      if (!folder || folder.kind === 'own-folder') {
        return undefined
      }
      return folder.kind === 'system-default' ? null : folder.accountId
    },
    paneStillMoves: async (pane) => {
      const pty = rt.ptysById.get(pane.pty.ptyId)
      const current = pty?.connected ? rt.claudePaneOf(pty) : null
      if (
        !current ||
        !pane.session ||
        current.session?.id !== pane.session.id ||
        isTeam(pane.pty.ptyId)
      ) {
        return false
      }
      return (await readAgentPaneForeground(rt.ptyController(), pane.pty.ptyId, 'claude')) === true
    },
    noteRestarted: (ptyId, accountId, context) => {
      if (context?.session) {
        rt.restartedClaudePanes.set(ptyId, { session: context.session, accountId })
      }
    }
  }
}

export function createAntigravityAutomaticTerminalAdapter(
  rt: AutomaticTerminalRuntime
): AutomaticSwitchTerminalAdapter {
  return {
    agents: ['antigravity'],
    resumes: true,
    hostAccount: () => AGY_HOST_SELECTION.current(),
    panes: async () => {
      await rt.agyPanePlans().catch(() => {})
      for (const ptyId of rt.agyTerminalNotes.keys()) {
        if (!rt.ptysById.get(ptyId)?.connected) {
          rt.forgetAgyInvocation(ptyId)
        }
      }
      const panes: AutomaticSwitchTerminalPane[] = []
      for (const [ptyId, pty] of Array.from(rt.ptysById)) {
        const terminal = pty.connected ? rt.agyTerminalOf(pty) : null
        const paneKey = terminal ? rt.paneOfPty(pty).paneKey : null
        if (!terminal || !paneKey || (await agyTerminalIsForeign(paneKey))) {
          continue
        }
        const running = await rt.agyInFront(ptyId)
        if (running === false) {
          rt.forgetAgyInvocation(ptyId)
        }
        if (running === true) {
          panes.push({
            agent: 'antigravity',
            pty: terminal.pty,
            paneKey,
            session: terminal.session
          })
        }
      }
      return panes
    },
    paneAccount: (pane) => {
      const account = rt.isReattachedPty(pane.pty)
        ? undefined
        : rt.agyTerminalNotes.get(pane.pty.ptyId)?.account
      return account && account !== '' ? account : undefined
    },
    paneStillMoves: async (pane) => {
      const pty = rt.ptysById.get(pane.pty.ptyId)
      const terminal = pty?.connected ? rt.agyTerminalOf(pty) : null
      if (!terminal || (terminal.session?.id ?? null) !== (pane.session?.id ?? null)) {
        return false
      }
      return (
        !(await agyTerminalIsForeign(pane.paneKey)) &&
        (await rt.agyInFront(pane.pty.ptyId)) === true
      )
    },
    noteRestarted: (ptyId, accountId, context) => {
      if (context?.previousPtyId) {
        rt.forgetAgyInvocation(context.previousPtyId)
      }
      if (accountId) {
        rt.agyTerminalNotes.set(ptyId, {
          account: accountId,
          conversationId: context?.session?.id ?? null,
          exit: AGY_HOST_SELECTION.track(accountId)
        })
      }
    }
  }
}

/** Moves a provider's idle local terminals off a spent account after a committed automatic switch. */
export class AutomaticPaneMover {
  private readonly chains = new Map<AutomaticSwitchProvider, Promise<unknown>>()

  constructor(private readonly deps: AutomaticPaneMoveDeps) {}

  moveAfterSwitch(
    provider: AutomaticSwitchProvider,
    terminal: AutomaticSwitchTerminalAdapter,
    fromAccountId: string | null | undefined
  ): Promise<void> {
    const previous = this.chains.get(provider) ?? Promise.resolve()
    const next = previous
      .then(() => this.runPass(provider, terminal, fromAccountId))
      .catch((error: unknown) => {
        console.warn('[runtime] could not move running terminals after automatic account switch', {
          provider,
          error
        })
      })
    this.chains.set(provider, next)
    return next
  }

  private async runPass(
    provider: AutomaticSwitchProvider,
    terminal: AutomaticSwitchTerminalAdapter,
    fromAccountId: string | null | undefined
  ): Promise<void> {
    if (!terminal.resumes || !this.deps.isSwitchingEnabled()) {
      return
    }
    const targetAccount = terminal.hostAccount()
    if (fromAccountId !== undefined && fromAccountId === targetAccount) {
      return
    }
    const panes = await terminal.panes()
    const holders = new Map<string, number>()
    for (const { session } of panes) {
      if (session) {
        holders.set(session.id, (holders.get(session.id) ?? 0) + 1)
      }
    }
    for (const pane of panes) {
      if (!this.deps.isSwitchingEnabled() || terminal.hostAccount() !== targetAccount) {
        return
      }
      const account = terminal.paneAccount(pane)
      if (
        account === undefined ||
        account === targetAccount ||
        (fromAccountId !== undefined && account !== fromAccountId) ||
        !isAgentPaneIdlePhase(this.deps.phaseOf(pane.paneKey)) ||
        pane.cannotFollow ||
        (pane.session && (holders.get(pane.session.id) ?? 0) > 1) ||
        this.deps.restartRefusalBeforeStop(pane.pty) !== null
      ) {
        continue
      }
      await this.restartPane(provider, terminal, pane, targetAccount)
    }
  }

  private async restartPane(
    provider: AutomaticSwitchProvider,
    terminal: AutomaticSwitchTerminalAdapter,
    pane: AutomaticSwitchTerminalPane,
    targetAccount: string | null
  ): Promise<void> {
    try {
      const canMoveNow = () =>
        this.deps.isSwitchingEnabled() &&
        terminal.hostAccount() === targetAccount &&
        isAgentPaneIdlePhase(this.deps.phaseOf(pane.paneKey))
      const result = await this.deps.restartAgentPaneInPlace(
        pane.pty.ptyId,
        { agent: pane.agent, providerSession: pane.session },
        async () => canMoveNow() && ((await terminal.paneStillMoves?.(pane)) ?? true),
        canMoveNow
      )
      if (!result.ok) {
        console.warn('[runtime] a terminal did not move after automatic account switch', {
          provider,
          ptyId: pane.pty.ptyId,
          reason: result.reason
        })
        return
      }
      const landed = terminal.hostAccount() === targetAccount ? targetAccount : undefined
      terminal.noteRestarted?.(result.ptyId, landed, {
        previousPtyId: pane.pty.ptyId,
        session: pane.session
      })
    } catch (error) {
      console.warn('[runtime] could not move a terminal after automatic account switch', {
        provider,
        ptyId: pane.pty.ptyId,
        error
      })
    }
  }
}

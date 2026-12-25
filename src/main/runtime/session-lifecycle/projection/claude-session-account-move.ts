import type { ClaudeRunningPaneMoves } from './claude-running-pane-account-move'
import type { AgentPaneRestarts, RunningAgentPanes } from './running-agent-panes'
import { resolveHostClaudePaneFolder } from './claude-host-account-switch'
import { isBusyAgentStatusRow } from './mcp-stale-terminal-pane-state'
import { canReadClaudeTranscript } from './claude-transcript-access'
import type { readPaneFront } from './agent-pane-foreground-read'
import { getClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { claudeSystemDefaultHasOtherLogin } from '../../../claude-accounts/selection/claude-system-default-sign-in'
import { accountHoldsNoLogin } from '../../../claude-accounts/selection/claude-account-selection-sync'
import {
  claudeFolderNeedsSignIn,
  claudePinLostSignIn,
  claudeSystemDefaultNeedsSignIn,
  type PinnedAccount,
  type SystemDefaultCheck
} from './claude-session-move-sign-in'
import {
  claudeMoveCrossesOrganization,
  isClaudePaneOnAccount,
  type ClaudeHostFolders,
  type ClaudePaneFolder
} from '../../../../shared/agent-accounts/claude/claude-pane-account-folder'
import {
  CLAUDE_ACCOUNT_PIN_ENV,
  encodeClaudeAccountPin
} from '../../../../shared/agent-accounts/claude/claude-account-pin'
import { carriesClaudeEnvLogin } from '../../../../shared/agent-accounts/claude/claude-profile-routing'
import type {
  ClaudeSessionAccount,
  ClaudeSessionMoveRefusal,
  ClaudeSessionMoveResult,
  ClaudeSessionTerminal
} from '../../../../shared/agent-accounts/claude/claude-session-move'
import type { AgentPaneRestartRefusal } from './restart-agent-pane-in-place'
import type { PaneRestartSession } from './restart-agent-pane-types'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { ClaudeRateLimitAccountsState } from '../../../../shared/agent-accounts/managed-account-types'

type PinChoice = PinnedAccount | { refusal: ClaudeSessionMoveRefusal }

/** The other restart refusals stop nothing and read as `busy`. */
const RESTART_REFUSALS: Partial<Record<AgentPaneRestartRefusal, ClaudeSessionMoveRefusal>> = {
  not_local: 'not_found',
  no_resume_command: 'no_session',
  stop_failed: 'restart_failed',
  create_failed: 'restart_failed'
}

const refused = (reason: ClaudeSessionMoveRefusal): ClaudeSessionMoveResult => ({
  ok: false,
  reason
})

const terminalOf = (pty: RuntimePtyWorktreeRecord): ClaudeSessionTerminal => ({
  ptyId: pty.ptyId,
  incarnationId: pty.incarnationId ?? null
})

const sameTerminal = (a: ClaudeSessionTerminal, pty: RuntimePtyWorktreeRecord): boolean =>
  a.ptyId === pty.ptyId && a.incarnationId === (pty.incarnationId ?? null)

export type ClaudeSessionAccountMovesHost = {
  getSettings(): ReturnType<RuntimeStore['getSettings']> | undefined
  getAccounts(): ClaudeRateLimitAccountsState
  ptyOfPane(paneKey: string): RuntimePtyWorktreeRecord | null
  readFront(ptyId: string): ReturnType<typeof readPaneFront>
}

/** Moves one Claude terminal to another account without touching the host's selection. */
export class ClaudeSessionAccountMoves {
  constructor(
    private readonly panes: RunningAgentPanes,
    private readonly restarts: AgentPaneRestarts,
    private readonly claudePanes: Pick<ClaudeRunningPaneMoves, 'paneOf' | 'restartedPanes'>,
    private readonly host: ClaudeSessionAccountMovesHost
  ) {}

  /** accounts.moveClaudeSession: restarts the terminal in `paneKey` and resumes its conversation
   *  pinned to `accountId` (null: System default), so later launches there stay on it too. Every
   *  other terminal and the selection stay as they are. A mid-turn Claude moves only with `stopWork`,
   *  with `sessionId` only while the pane still runs that conversation, and with `terminal` only
   *  while that terminal still holds the pane. */
  async move(args: {
    paneKey: string
    accountId: string | null
    stopWork?: boolean
    sessionId?: string
    terminal?: ClaudeSessionTerminal
  }): Promise<ClaudeSessionMoveResult> {
    const pty = this.host.ptyOfPane(args.paneKey)
    if (!pty?.connected) {
      return refused('not_found')
    }
    // The restart reads the terminal only after the awaits below; the stop must find this one.
    const asked = args.terminal ?? terminalOf(pty)
    if (!sameTerminal(asked, pty)) {
      return refused('session_changed')
    }
    const pane = this.claudePanes.paneOf(pty)
    if (!pane || this.panes.isAgentTeamsLead(pty.ptyId)) {
      return refused('not_supported')
    }
    const { session } = pane
    if (!session) {
      return refused('no_session')
    }
    if (args.sessionId !== undefined && session.id !== args.sessionId) {
      return refused('session_changed')
    }
    const isWorking = (): boolean =>
      this.panes.statusRowsOf(args.paneKey).some(isBusyAgentStatusRow)
    const working = isWorking()
    if (working && !args.stopWork) {
      return refused('working')
    }
    const host = this.freshClaudeHostFolders()
    const folder = this.claudeSessionFolder(pty.ptyId, session.transcriptPath, host)
    if (folder && isClaudePaneOnAccount(folder, args.accountId, host)) {
      return refused('already_there')
    }
    // Only account folders and System default share their conversations; another folder's stay there.
    if (folder?.kind === 'own-folder') {
      return refused('history_elsewhere')
    }
    if (claudeMoveCrossesOrganization(folder, args.accountId, host)) {
      return refused('other_organization')
    }
    const choice = await this.claudeAccountPinFor(args.accountId)
    if ('refusal' in choice) {
      return refused(choice.refusal)
    }
    // A folder whose `projects` leads elsewhere cannot resume it; check before the stop. The host
    // lists System default's folder only beside saved accounts, so the router names it otherwise.
    const targetDir =
      choice.pin.kind === 'config-dir'
        ? choice.pin.configDir
        : (host.systemDefaultHome ?? getClaudeProfileRouter()?.systemDefaultHome())
    if (!targetDir) {
      return refused('history_unreachable')
    }
    // Read again in the last check and at the stop: a sign-out during the awaits refuses rather
    // than stops.
    const envLogin = carriesClaudeEnvLogin(pty.launchConfig?.agentEnv, process.platform)
    let checked: SystemDefaultCheck | undefined
    const systemDefaultSignedOut = async (): Promise<boolean> => {
      if (choice.pin.kind !== 'system-default' || envLogin) {
        return false
      }
      const host = this.freshClaudeHostFolders()
      const [otherLogin, signedOut] = await Promise.all([
        claudeSystemDefaultHasOtherLogin(targetDir).catch(() => false),
        claudeSystemDefaultNeedsSignIn(targetDir, host.systemDefaultEmail, undefined)
      ])
      // Keep the account an earlier check found: macOS reports no issue until its CLI fails.
      checked = { email: host.systemDefaultEmail ?? checked?.email, otherLogin }
      return signedOut || claudePinLostSignIn(choice, host, checked)
    }
    if (await systemDefaultSignedOut()) {
      return refused('needs_sign_in')
    }
    if (!(await canReadClaudeTranscript(session, targetDir))) {
      return refused('history_unreachable')
    }
    // Set when one of the checks below refused the restart. A turn that starts while the folder is
    // prepared asks for consent, as one before it does.
    let refusal: ClaudeSessionMoveRefusal | undefined
    // No `alreadyAtRest`: a held worker's Dispatch decides whether its resumed turn goes on.
    const restart: PaneRestartSession = {
      agent: 'claude',
      providerSession: session,
      extraLaunchEnv: { [CLAUDE_ACCOUNT_PIN_ENV]: encodeClaudeAccountPin(choice.pin) },
      lastCheck: async () => {
        const front = await this.host.readFront(pty.ptyId)
        // A turn keeps Claude in front, whatever its tools show as.
        if (front === 'other' && !isWorking()) {
          refusal = 'other_program'
        } else if (
          front === 'agent' &&
          // Until a hook names it, a Claude in front may be a new conversation started in the pane.
          !this.panes
            .statusRowsOf(args.paneKey)
            .some((row) => row.agentType === 'claude' && !row.providerSessionOnly)
        ) {
          refusal = 'busy'
        }
        return refusal === undefined
      }
    }
    const runsSession = (current: RuntimePtyWorktreeRecord): boolean => {
      const id = this.claudePanes.paneOf(current)?.session?.id
      refusal = id !== undefined && id !== session.id ? 'session_changed' : undefined
      return id === session.id
    }
    const result = await this.restarts.restart(
      pty.ptyId,
      restart,
      async () => {
        refusal = undefined
        const current = this.panes.ptys.get(pty.ptyId)
        if (!current?.connected || !runsSession(current)) {
          return false
        }
        if (await systemDefaultSignedOut()) {
          refusal = 'needs_sign_in'
        }
        return refusal === undefined
      },
      // Last before the stop: the same terminal and conversation, outside Agent Teams, the pin still
      // signed in and inside its organization after the awaits, and a new turn only with consent.
      (current) => {
        try {
          if (!sameTerminal(asked, current)) {
            refusal = 'session_changed'
            return false
          }
          if (!runsSession(current) || this.panes.isAgentTeamsLead(current.ptyId)) {
            return false
          }
          const host = this.freshClaudeHostFolders()
          if (claudePinLostSignIn(choice, host, checked)) {
            refusal = 'needs_sign_in'
          } else if (claudeMoveCrossesOrganization(folder, choice.accountId, host)) {
            refusal = 'other_organization'
          } else {
            refusal = args.stopWork !== true && isWorking() ? 'working' : undefined
          }
        } catch {
          // A throw here would read as a failed stop, though nothing stopped.
          refusal = 'busy'
        }
        return refusal === undefined
      }
    )
    if (!result.ok) {
      const holder = this.host.ptyOfPane(args.paneKey)
      const replaced =
        result.reason === 'not_local' && holder?.connected && !sameTerminal(asked, holder)
      return refused(
        refusal ?? (replaced ? 'session_changed' : (RESTART_REFUSALS[result.reason] ?? 'busy'))
      )
    }
    // Its launch-seeded row still names the old folder until a hook names the pinned one.
    this.claudePanes.restartedPanes.set(result.ptyId, { session, accountId: choice.accountId })
    return { ok: true }
  }

  /** accounts.claudeSessionAccount: the account the conversation in `paneKey` runs on, a move
   *  included before its restarted Claude names the new folder, and the accounts it cannot move to. */
  async describe(paneKey: string): Promise<ClaudeSessionAccount> {
    const pty = this.host.ptyOfPane(paneKey)
    const session = pty?.connected ? this.claudePanes.paneOf(pty)?.session : null
    if (!pty || !session) {
      return {
        folder: null,
        sessionId: null,
        terminal: null,
        otherOrganization: [],
        systemDefaultNeedsSignIn: false
      }
    }
    const host = this.host.getAccounts()
    const folder = this.claudeSessionFolder(pty.ptyId, session.transcriptPath, host)
    return {
      folder: folder ?? null,
      sessionId: session.id,
      terminal: terminalOf(pty),
      otherOrganization: [null, ...host.accounts.map((account) => account.id)].filter((accountId) =>
        claudeMoveCrossesOrganization(folder, accountId, host)
      ),
      systemDefaultNeedsSignIn: await claudeSystemDefaultNeedsSignIn(
        host.systemDefaultHome ?? getClaudeProfileRouter()?.systemDefaultHome(),
        host.systemDefaultEmail,
        pty.launchConfig?.agentEnv
      )
    }
  }

  /** The host's folders with System default's login read now; the snapshot keeps it five seconds. */
  private freshClaudeHostFolders(): ClaudeHostFolders {
    const host = this.host.getAccounts()
    const router = getClaudeProfileRouter()
    if (!router) {
      return host
    }
    const login = router.systemDefaultLogin()
    return {
      accounts: host.accounts,
      systemDefaultHome: host.systemDefaultHome,
      systemDefaultEmail: login?.email,
      systemDefaultOrganizationUuid: login?.organizationUuid ?? undefined
    }
  }

  /** The folder a pane's conversation runs in: a restart's account until a hook names its own. */
  private claudeSessionFolder(
    ptyId: string,
    transcriptPath: string | undefined,
    host: ClaudeHostFolders
  ): ClaudePaneFolder | undefined {
    return resolveHostClaudePaneFolder(
      this.claudePanes.restartedPanes.get(ptyId),
      transcriptPath,
      this.host.getSettings()?.claudeManagedAccounts ?? [],
      host,
      process.platform
    )
  }

  /** The host folder `accountId` launches in, set up for a resume; an account whose own folder
   *  holds no login runs on System default when that login is the account's. */
  private async claudeAccountPinFor(accountId: string | null): Promise<PinChoice> {
    if (accountId === null) {
      return { pin: { kind: 'system-default' }, accountId: null }
    }
    const router = getClaudeProfileRouter()
    const saved = router?.savedAccount(accountId)
    if (!router || !saved || saved.managedAuthRuntime === 'wsl') {
      return { refusal: 'account_unavailable' }
    }
    if (router.coveredBySystemDefault(accountId)) {
      return { pin: { kind: 'system-default' }, accountId: null }
    }
    if (claudeFolderNeedsSignIn(this.host.getAccounts(), accountId)) {
      return { refusal: 'needs_sign_in' }
    }
    try {
      const configDir = await router.prepareAccount(accountId)
      // A store with no login, not even a refreshable one, would launch the terminal signed out.
      if (await accountHoldsNoLogin(configDir).catch(() => false)) {
        return { refusal: 'needs_sign_in' }
      }
      return { pin: { kind: 'config-dir', configDir }, accountId }
    } catch {
      return { refusal: 'account_unavailable' }
    }
  }
}

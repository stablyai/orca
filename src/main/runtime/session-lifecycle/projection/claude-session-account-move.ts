import { access } from 'node:fs/promises'
import { OrcaRuntimeWithClaudeRunningPaneAccountMove } from './claude-running-pane-account-move'
import { resolveHostClaudePaneFolder } from './claude-host-account-switch'
import { isBusyAgentStatusRow } from './mcp-stale-terminal-pane-state'
import { getClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import {
  claudeMoveCrossesOrganization,
  claudeTranscriptPathIn,
  isClaudePaneOnAccount,
  type ClaudeHostFolders,
  type ClaudePaneFolder
} from '../../../../shared/agent-accounts/claude/claude-pane-account-folder'
import {
  CLAUDE_ACCOUNT_PIN_ENV,
  encodeClaudeAccountPin,
  type ClaudeAccountPin
} from '../../../../shared/agent-accounts/claude/claude-account-pin'
import type {
  ClaudeSessionAccount,
  ClaudeSessionMoveRefusal,
  ClaudeSessionMoveResult
} from '../../../../shared/agent-accounts/claude/claude-session-move'
import type { AgentPaneRestartRefusal } from './restart-agent-pane-in-place'

type PinChoice =
  | { pin: ClaudeAccountPin; accountId: string | null }
  | { refusal: ClaudeSessionMoveRefusal }

const RESTART_REFUSALS: Record<AgentPaneRestartRefusal, ClaudeSessionMoveRefusal> = {
  not_local: 'not_found',
  viewer_cannot_follow: 'busy',
  no_resume_command: 'no_session',
  busy: 'busy',
  saved_layout_differs: 'restart_failed',
  stop_failed: 'restart_failed',
  create_failed: 'restart_failed'
}

const refused = (reason: ClaudeSessionMoveRefusal): ClaudeSessionMoveResult => ({
  ok: false,
  reason
})

const isReadable = (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false
  )

/** Moves one Claude terminal to another account without touching the host's selection. */
export abstract class OrcaRuntimeWithClaudeSessionAccountMove extends OrcaRuntimeWithClaudeRunningPaneAccountMove {
  /** accounts.moveClaudeSession: restarts the terminal in `paneKey` and resumes its conversation
   *  pinned to `accountId` (null: System default), so later launches there stay on it too. Every
   *  other terminal and the selection stay as they are. A mid-turn Claude moves only with `stopWork`. */
  async moveClaudeSessionToAccount(args: {
    paneKey: string
    accountId: string | null
    stopWork?: boolean
  }): Promise<ClaudeSessionMoveResult> {
    const pty = this.getPtyRecordForPaneKey(args.paneKey)
    if (!pty?.connected) {
      return refused('not_found')
    }
    const pane = this.claudePaneOf(pty)
    const handle = this.handleByPtyId.get(pty.ptyId)
    if (!pane || (handle !== undefined && this.claudeAgentTeams.holdsHandle(handle))) {
      return refused('not_supported')
    }
    const { session } = pane
    if (!session) {
      return refused('no_session')
    }
    const isWorking = (): boolean =>
      this.getAgentStatusRowsForPane(args.paneKey).some(isBusyAgentStatusRow)
    const working = isWorking()
    if (working && !args.stopWork) {
      return refused('working')
    }
    const host = this.accounts.getClaudeAccountsSnapshot()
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
    // A folder whose `projects` leads elsewhere cannot resume it; check before the stop.
    const targetDir =
      choice.pin.kind === 'config-dir' ? choice.pin.configDir : host.systemDefaultHome
    const targetTranscript = targetDir
      ? claudeTranscriptPathIn(session.transcriptPath, targetDir)
      : undefined
    if (targetTranscript && !(await isReadable(targetTranscript))) {
      return refused('history_unreachable')
    }
    // A turn that starts while the folder is prepared asks for consent, as one before it does.
    let turnStarted = false
    const result = await this.restartAgentPaneInPlace(
      pty.ptyId,
      {
        agent: 'claude',
        providerSession: session,
        alreadyAtRest: !working,
        extraLaunchEnv: { [CLAUDE_ACCOUNT_PIN_ENV]: encodeClaudeAccountPin(choice.pin) }
      },
      () => {
        const current = this.ptysById.get(pty.ptyId)
        return Boolean(current?.connected && this.claudePaneOf(current)?.session?.id === session.id)
      },
      // Last before the stop: the same conversation, outside Agent Teams, and a new turn only with consent.
      (current) => {
        const currentHandle = this.handleByPtyId.get(current.ptyId)
        if (
          this.claudePaneOf(current)?.session?.id !== session.id ||
          (currentHandle !== undefined && this.claudeAgentTeams.holdsHandle(currentHandle))
        ) {
          return false
        }
        turnStarted = args.stopWork !== true && isWorking()
        return !turnStarted
      }
    )
    if (!result.ok) {
      return refused(turnStarted ? 'working' : RESTART_REFUSALS[result.reason])
    }
    // Its launch-seeded row still names the old folder until a hook names the pinned one.
    this.restartedClaudePanes.set(result.ptyId, { session, accountId: choice.accountId })
    return { ok: true }
  }

  /** accounts.claudeSessionAccount: the account the conversation in `paneKey` runs on, a move
   *  included before its restarted Claude names the new folder, and the accounts it cannot move to. */
  describeClaudeSessionAccount(paneKey: string): ClaudeSessionAccount {
    const pty = this.getPtyRecordForPaneKey(paneKey)
    const session = pty?.connected ? this.claudePaneOf(pty)?.session : null
    if (!pty || !session) {
      return { folder: null, otherOrganization: [] }
    }
    const host = this.accounts.getClaudeAccountsSnapshot()
    const folder = this.claudeSessionFolder(pty.ptyId, session.transcriptPath, host)
    return {
      folder: folder ?? null,
      otherOrganization: [null, ...host.accounts.map((account) => account.id)].filter((accountId) =>
        claudeMoveCrossesOrganization(folder, accountId, host)
      )
    }
  }

  /** The folder a pane's conversation runs in: a restart's account until a hook names its own. */
  private claudeSessionFolder(
    ptyId: string,
    transcriptPath: string | undefined,
    host: ClaudeHostFolders
  ): ClaudePaneFolder | undefined {
    return resolveHostClaudePaneFolder(
      this.restartedClaudePanes.get(ptyId),
      transcriptPath,
      this.store?.getSettings().claudeManagedAccounts ?? [],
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
    if (!router.accountLogin(accountId)) {
      return { refusal: 'needs_sign_in' }
    }
    try {
      const configDir = await router.prepareAccount(accountId)
      return { pin: { kind: 'config-dir', configDir }, accountId }
    } catch {
      return { refusal: 'account_unavailable' }
    }
  }
}

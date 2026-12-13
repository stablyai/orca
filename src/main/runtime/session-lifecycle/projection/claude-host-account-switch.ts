import { normalizeCodexAccountSelectionTarget } from '../../../../shared/agent-accounts/codex/codex-selection-lane'
import {
  claudeLaunchAccountId,
  isClaudePaneOnAccount,
  claudeTranscriptConfigDir,
  resolveClaudePaneFolder,
  type ClaudeHostFolders,
  type ClaudeHostSelectionChange,
  type ClaudePaneFolder
} from '../../../../shared/agent-accounts/claude/claude-pane-account-folder'
import type {
  ClaudeHostRunningSessionsMove,
  ClaudeManagedAccount
} from '../../../../shared/agent-accounts/managed-account-types'
import type { ClaudeResumeFolder } from '../../../../shared/agent-launch/startup/claude-resume-folder'
import type { AgentProviderSessionMetadata } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'

export type ClaudePane = {
  pty: RuntimePtyWorktreeRecord
  paneKey: string
  session: AgentProviderSessionMetadata | null
  /** Its last hook said the turn ended, so a restart cuts no work. */
  idle: boolean
}
export type ClaudePaneRestart = ClaudePane & {
  session: AgentProviderSessionMetadata
  /** Restarted without an explicit Restart, so only while its turn stays ended. */
  onlyIdle: boolean
}

/** The launch accounts a selection goes between, and whether it moves the host's own: a WSL lane
 *  keeps its own pointer, and the same account again moves nothing. */
export function claudeHostAccountSwitch(change: ClaudeHostSelectionChange): {
  fromAccountId: string | null
  toAccountId: string | null
  movesHost: boolean
  /** Whether moving a pane in this folder to the new account would cross organizations. */
  crossesOrganization: (folder: ClaudePaneFolder | undefined) => boolean
} {
  const fromAccountId = claudeLaunchAccountId(change.before.state, change.before.accountId)
  const toAccountId = claudeLaunchAccountId(change.after.state, change.after.accountId)
  return {
    fromAccountId,
    toAccountId,
    movesHost:
      normalizeCodexAccountSelectionTarget(change.target).runtime === 'host' &&
      fromAccountId !== toAccountId,
    crossesOrganization: (folder) =>
      claudeMoveCrossesOrganization(folder, toAccountId, change.after.state)
  }
}

export type AskedClaudeMove = {
  change: ClaudeHostSelectionChange
  askId: string
  /** Exact PTYs counted by this Ask, so answering it never stops sessions added or unheld later. */
  ptyIds: ReadonlySet<string>
}

export function countClaudeSessionHolders(
  panes: readonly { session: { id: string } | null }[]
): Map<string, number> {
  const holders = new Map<string, number>()
  for (const { session } of panes) {
    if (session) {
      holders.set(session.id, (holders.get(session.id) ?? 0) + 1)
    }
  }
  return holders
}

export function buildClaudeHostMoveSummary(
  restarting: number,
  notMoved: number,
  canRestart: number,
  askId: string | undefined
): ClaudeHostRunningSessionsMove | undefined {
  if (restarting + notMoved === 0) {
    return undefined
  }
  return {
    restarting,
    notMoved,
    ...(canRestart ? { canRestart } : {}),
    ...(askId ? { askId } : {})
  }
}

export function resolveHostClaudePaneFolder(
  restarted: { accountId: string | null | undefined } | undefined,
  transcriptPath: string | undefined,
  saved: readonly ClaudeManagedAccount[],
  host: ClaudeHostFolders,
  platform: NodeJS.Platform
): ClaudePaneFolder | undefined {
  if (restarted) {
    if (restarted.accountId === undefined) {
      return undefined
    }
    return restarted.accountId === null
      ? { kind: 'system-default' }
      : { kind: 'account', accountId: restarted.accountId }
  }
  return resolveClaudePaneFolder(transcriptPath, saved, host, platform)
}

/** Claude refuses to resume a conversation under another organization ("This session belongs to
 *  another account"), so a move there would strand the pane; unknown organizations don't block. */
export function claudeMoveCrossesOrganization(
  folder: ClaudePaneFolder | undefined,
  toAccountId: string | null,
  host: ClaudeHostFolders
): boolean {
  const organizationOf = (accountId: string | null) =>
    accountId === null
      ? host.systemDefaultOrganizationUuid
      : host.accounts.find((account) => account.id === accountId)?.organizationUuid
  const from =
    folder?.kind === 'account'
      ? organizationOf(folder.accountId)
      : folder?.kind === 'system-default'
        ? organizationOf(null)
        : undefined
  const to = organizationOf(toAccountId)
  return !!from && !!to && from !== to
}

/** The folder an in-place restart resumes a host pane's conversation in when it is not the selected
 *  account's launch folder. Undefined resumes it on the selection, as when its folder is unknown,
 *  signed out, or removed. */
export function claudeOwningResumeFolder(
  restarted: { accountId: string | null | undefined } | undefined,
  transcriptPath: string | undefined,
  saved: readonly ClaudeManagedAccount[],
  host: ClaudeHostFolders & { activeAccountId: string | null },
  platform: NodeJS.Platform
): ClaudeResumeFolder | undefined {
  const folder = resolveHostClaudePaneFolder(restarted, transcriptPath, saved, host, platform)
  if (folder?.kind === 'own-folder') {
    const configDir = claudeTranscriptConfigDir(transcriptPath)
    return configDir ? { kind: 'config-dir', configDir } : undefined
  }
  const selected = claudeLaunchAccountId(host, host.activeAccountId)
  const account =
    folder?.kind === 'account'
      ? host.accounts.find((candidate) => candidate.id === folder.accountId)
      : undefined
  const launchId =
    folder?.kind === 'system-default' ? null : account && claudeLaunchAccountId(host, account.id)
  if (launchId === undefined || launchId === selected) {
    return undefined
  }
  // Like an account's folder, System default is only used while it is signed in.
  if (launchId === null) {
    return host.systemDefaultEmail ? { kind: 'system-default' } : undefined
  }
  return account?.home && !account.needsSignIn
    ? { kind: 'config-dir', configDir: account.home }
    : undefined
}

/** An answer restarts what its Ask left, unless a later switch moved the host off that account.
 *  Checked against the host's selection now, never the snapshot the answering toast kept. */
export function answeredClaudeMove(
  asked: AskedClaudeMove | undefined,
  change: ClaudeHostSelectionChange,
  current: ClaudeHostFolders & { activeAccountId: string | null }
): { change: ClaudeHostSelectionChange; ptyIds: ReadonlySet<string> } | undefined {
  if (!asked || change.answersAskFor === undefined) {
    return undefined
  }
  if (change.answersAskId !== undefined && change.answersAskId !== asked.askId) {
    return undefined
  }
  const selected = claudeLaunchAccountId(current, current.activeAccountId)
  return selected === claudeLaunchAccountId(current, change.answersAskFor) &&
    selected === claudeLaunchAccountId(asked.change.after.state, asked.change.after.accountId)
    ? {
        change: {
          ...asked.change,
          after: { state: current, accountId: current.activeAccountId },
          runningSessions: 'restart'
        },
        ptyIds: asked.ptyIds
      }
    : undefined
}

/** Whether a pane still has to move to the account selected now: not already on it, and not into
 *  another organization, as the selection may have changed since the plan. */
export function claudePaneStillNeedsMove(
  restarted: { accountId: string | null | undefined } | undefined,
  transcriptPath: string | undefined,
  saved: readonly ClaudeManagedAccount[],
  host: ClaudeHostFolders & { activeAccountId: string | null }
): boolean {
  const folder = resolveHostClaudePaneFolder(
    restarted,
    transcriptPath,
    saved,
    host,
    process.platform
  )
  const destination = claudeLaunchAccountId(host, host.activeAccountId)
  return (
    !isClaudePaneOnAccount(folder, destination, host) &&
    !claudeMoveCrossesOrganization(folder, destination, host)
  )
}

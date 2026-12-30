import { normalizeCodexAccountSelectionTarget } from '../../../../shared/agent-accounts/codex/codex-selection-lane'
import {
  claudeLaunchAccountId,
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
import { isRemoteRuntimePtyId } from '#shared/remote-runtime/remote-runtime-pty-id'
import { getPinnedClaudeAccountIdForPty } from '../../../claude-accounts/claude-pinned-pty-registry'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type { AddedReplyField } from '#shared/rpc-contract/added-reply-field'

/** The launch accounts a selection goes between, and whether it moves the host's own: a WSL lane
 *  keeps its own pointer, and the same account again moves nothing. */
export function claudeHostAccountSwitch(change: ClaudeHostSelectionChange): {
  fromAccountId: string | null
  toAccountId: string | null
  movesHost: boolean
} {
  const fromAccountId = claudeLaunchAccountId(change.before.state, change.before.accountId)
  const toAccountId = claudeLaunchAccountId(change.after.state, change.after.accountId)
  return {
    fromAccountId,
    toAccountId,
    movesHost:
      normalizeCodexAccountSelectionTarget(change.target).runtime === 'host' &&
      fromAccountId !== toAccountId
  }
}

/** SSH relay, other servers', WSL and account-pinned terminals: this host's switch never moves them. */
export function keepsOwnClaudeLogin(pty: RuntimePtyWorktreeRecord): boolean {
  return (
    pty.connectionId !== null ||
    isRemoteRuntimePtyId(pty.ptyId) ||
    Boolean(pty.isWsl) ||
    Boolean(getPinnedClaudeAccountIdForPty(pty.ptyId))
  )
}

export type ClaudePane = {
  pty: RuntimePtyWorktreeRecord
  paneKey: string
  session: AgentProviderSessionMetadata | null
  cannotFollow?: true
}

export type ClaudePaneRestart = ClaudePane & {
  session: AgentProviderSessionMetadata
  /** Only a person's answer to Ask may discard what is typed in the prompt. */
  keepsUnsentText: boolean
}

export type RestartedClaudePane = {
  session: AgentProviderSessionMetadata
  /** `undefined`: switches kept landing while it restarted, so its account is unknown. */
  accountId: string | null | undefined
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

type MoveAdds<Field extends keyof ClaudeHostRunningSessionsMove> = AddedReplyField<
  ClaudeHostRunningSessionsMove,
  Field
>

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
    ...(canRestart ? ({ canRestart } satisfies MoveAdds<'canRestart'>) : {}),
    ...(askId ? ({ askId } satisfies MoveAdds<'askId'>) : {})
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

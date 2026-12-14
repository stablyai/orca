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
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { isIdleForAccountSwitch } from '../../../../shared/agent-status/lifecycle/agent-account-switch-idle'
import { normalizeAgentProviderSession } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { RuntimeTerminalAttention } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'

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

export type AskedClaudeMove = {
  change: ClaudeHostSelectionChange
  askId: string
  /** Exact PTYs counted by this Ask, so answering it never stops sessions added or unheld later. */
  ptyIds: ReadonlySet<string>
}

/** The window's idle rule on this host's evidence: a hook from this live process says the turn on
 *  `sessionId` ended cleanly, with no draft, child, dispatch or remote viewer. */
export function isClaudePaneIdleForSwitch(
  rows: readonly AgentStatusIpcPayload[],
  sessionId: string,
  /** This process's handle, only when main started it and the pane's latest status came from it. */
  liveHandle: string | undefined,
  orchestration: AgentStatusIpcPayload['orchestration'],
  readAttention: () => RuntimeTerminalAttention
): boolean {
  const row = rows.find((candidate) => candidate.agentType === 'claude')
  // Launch placeholders, retained identities, slept or restored rows prove nothing about this process.
  if (
    !row ||
    liveHandle === undefined ||
    // Title and OSC replays (say after a reattach) restate a row; only Claude's own hook proves its turn ended.
    row.observation?.origin !== 'hook' ||
    // A session start reports no finished turn.
    row.sessionBoundary ||
    row.providerSessionOnly ||
    row.restoredUnconfirmed ||
    row.paneSleep ||
    row.structuredHost ||
    row.claudeTaskWakeupPending ||
    row.executionHost === 'shared' ||
    normalizeAgentProviderSession(row.providerSession)?.id !== sessionId ||
    (row.terminalHandle !== undefined && row.terminalHandle !== liveHandle)
  ) {
    return false
  }
  const { lastInputAt, shownRemotely } = readAttention()
  return isIdleForAccountSwitch(
    { ...row, orchestration: row.orchestration ?? orchestration },
    'claude',
    lastInputAt,
    shownRemotely
  )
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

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
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import { isClaudePaneOnAccount } from '../../../../shared/agent-accounts/claude/claude-pane-account-folder'
import { readAgentPaneForeground } from './agent-pane-foreground-read'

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

export type HostClaudePane = {
  pty: RuntimePtyWorktreeRecord
  paneKey: string
  session: AgentProviderSessionMetadata | null
}

export type HostClaudePaneRestart = HostClaudePane & {
  session: AgentProviderSessionMetadata
  /** Auto-restarted under Ask: requires verified idle safety right up to stop, no retry bypass. */
  idleOnly?: true
}

export function isHostClaudePaneOnSelectedAccount(args: {
  restarted: { accountId: string | null | undefined } | undefined
  transcriptPath: string | undefined
  saved: readonly ClaudeManagedAccount[]
  host: ClaudeHostFolders & { activeAccountId: string | null }
  platform: NodeJS.Platform
}): boolean {
  return isClaudePaneOnAccount(
    resolveHostClaudePaneFolder(
      args.restarted,
      args.transcriptPath,
      args.saved,
      args.host,
      args.platform
    ),
    claudeLaunchAccountId(args.host, args.host.activeAccountId),
    args.host
  )
}

export async function planHostClaudePaneMove(args: {
  panes: readonly HostClaudePane[]
  policy: 'ask' | 'restart'
  fromAccountId: string | null
  host: ClaudeHostFolders
  saved: readonly ClaudeManagedAccount[]
  isDesktopHost: boolean
  heldPtyIds: ReadonlySet<string>
  onlyPtyIds?: ReadonlySet<string>
  restartedClaudePanes: ReadonlyMap<string, { accountId: string | null | undefined }>
  ptyController: Parameters<typeof readAgentPaneForeground>[0]
  isAgentTeamsPty: (ptyId: string) => boolean
  restartRefusalBeforeStop: (pty: RuntimePtyWorktreeRecord) => string | null
  isSafeForIdleSwitch: (pane: HostClaudePaneRestart) => boolean
  getLiveHostAccounts: () => ClaudeHostFolders & { activeAccountId: string | null }
  reservePane: (paneKey: string) => void
}): Promise<{
  restart: HostClaudePaneRestart[]
  canRestartPtyIds: Set<string>
  notMoved: number
  canRestart: number
}> {
  const holders = countClaudeSessionHolders(args.panes)
  const restart: HostClaudePaneRestart[] = []
  const canRestartPtyIds = new Set<string>()
  let notMoved = 0
  let canRestart = 0
  for (const pane of args.panes) {
    if (args.onlyPtyIds && !args.onlyPtyIds.has(pane.pty.ptyId)) {
      continue
    }
    const folder = resolveHostClaudePaneFolder(
      args.restartedClaudePanes.get(pane.pty.ptyId),
      pane.session?.transcriptPath,
      args.saved,
      args.host,
      process.platform
    )
    const onOutgoing = isClaudePaneOnAccount(folder, args.fromAccountId, args.host)
    // The renderer's rule: an unread folder or session may be on the outgoing account.
    const mayBeOnOutgoing = !pane.session || !folder || onOutgoing
    // A window that holds the pane moves it itself.
    if (args.heldPtyIds.has(pane.pty.ptyId) || folder?.kind === 'own-folder' || !mayBeOnOutgoing) {
      continue
    }
    const running = await readAgentPaneForeground(args.ptyController, pane.pty.ptyId, 'claude')
    if (running === false) {
      continue
    }
    if (
      running !== true ||
      !pane.session ||
      !folder ||
      args.isAgentTeamsPty(pane.pty.ptyId) ||
      (holders.get(pane.session.id) ?? 0) > 1 ||
      // A restart would refuse it: counted here, so the switch's toast says it stayed behind.
      args.restartRefusalBeforeStop(pane.pty) !== null
    ) {
      notMoved += 1
      continue
    }
    if (args.policy !== 'restart') {
      const candidate: HostClaudePaneRestart = { ...pane, session: pane.session, idleOnly: true }
      if (args.isDesktopHost && args.isSafeForIdleSwitch(candidate)) {
        const currentHost = args.getLiveHostAccounts()
        if (
          !isClaudePaneOnAccount(
            folder,
            claudeLaunchAccountId(currentHost, currentHost.activeAccountId),
            currentHost
          )
        ) {
          restart.push(candidate)
          args.reservePane(pane.paneKey)
        }
        continue
      }
      notMoved += 1
      canRestart += 1
      canRestartPtyIds.add(pane.pty.ptyId)
      continue
    }
    restart.push({ ...pane, session: pane.session })
    args.reservePane(pane.paneKey)
  }
  return { restart, canRestartPtyIds, notMoved, canRestart }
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

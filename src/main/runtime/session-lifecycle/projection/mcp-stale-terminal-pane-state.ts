import { access } from 'node:fs/promises'
import { basename, dirname, resolve } from 'node:path'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import type { AgentProviderSessionMetadata } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { normalizeMcpAgentId } from '../../../../shared/mcp-servers/mcp-servers'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { ClaudeResumeFolder } from '../../../../shared/agent-launch/startup/claude-resume-folder'
import { getAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import { claudeTranscriptConfigDir } from '../../../../shared/agent-accounts/claude/claude-pane-account-folder'
import type { ClaudeRateLimitAccountsState } from '../../../../shared/agent-accounts/managed-account-types'
import { isClaudeProfileHome } from '../../../claude-accounts/profiles/claude-profile-paths'
import { normalizeClaudeRuntimeSelection } from '../../../claude-accounts/selection/runtime-selection'
import { claudeOwningResumeFolder } from './claude-host-account-switch'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type { TerminalMcpPaneLaunch } from '../../../mcp-servers/terminal/terminal-mcp-launch'

type StaleTerminalSession = { agent: TuiAgent; providerSession: AgentProviderSessionMetadata }

export type StaleTerminal = {
  pty: RuntimePtyWorktreeRecord
  pane: TerminalMcpPaneLaunch
  /** Its agent's conversation, which a restart resumes; null when none is known. */
  session: StaleTerminalSession | null
  /** Live agent or child work is running in this pane; never restarted automatically. */
  busy: boolean
  /** Safe to stop and resume in place right now. */
  restartable: boolean
}

export function isBusyAgentStatusRow(row: AgentStatusIpcPayload): boolean {
  if (row.providerSessionOnly || row.restoredUnconfirmed) {
    return false
  }
  return (
    row.state !== 'done' ||
    (row.mainAgent !== undefined && row.mainAgent.state !== 'done') ||
    (row.backgroundCommands?.length ?? 0) > 0 ||
    row.subagents?.some((subagent) => subagent.state !== 'idle') === true ||
    row.claudeTaskWakeupPending !== undefined
  )
}

export function sessionHolderKey(session: StaleTerminalSession): string {
  return `${normalizeMcpAgentId(session.agent)}\0${session.providerSession.id}`
}

/** The agent the pane launched. A terminal that outlived the host's restart has no launch record
 *  until its pane reattaches, so the MCP record (which names the CLI it runs) stands in. */
export function mcpTerminalAgent(
  pty: RuntimePtyWorktreeRecord,
  pane: TerminalMcpPaneLaunch
): TuiAgent | null {
  return pty.launchAgent ?? (isTuiAgent(pane.agent) ? pane.agent : null)
}

/** A conversation resumes on the account that holds it, against the selection now. A restart note
 *  about another conversation is stale. */
export function mcpRestartClaudeResumeFolder(
  providerSession: AgentProviderSessionMetadata,
  restartNote: { session: { id: string }; accountId: string | null | undefined } | undefined,
  folders: ClaudeRateLimitAccountsState,
  settings: Partial<
    Pick<
      GlobalSettings,
      | 'claudeManagedAccounts'
      | 'activeClaudeManagedAccountId'
      | 'activeClaudeManagedAccountIdsByRuntime'
    >
  >
): ClaudeResumeFolder | undefined {
  return claudeOwningResumeFolder(
    restartNote?.session.id === providerSession.id ? restartNote : undefined,
    providerSession.transcriptPath,
    settings.claudeManagedAccounts ?? [],
    { ...folders, activeAccountId: normalizeClaudeRuntimeSelection(settings).host },
    process.platform
  )
}

export function isUnsavedClaudeProfileFolder(
  session: AgentProviderSessionMetadata,
  restartNote: { session: { id: string }; accountId: string | null | undefined } | undefined,
  saved: GlobalSettings['claudeManagedAccounts']
): boolean {
  const dir = claudeTranscriptConfigDir(session.transcriptPath)
  const id =
    restartNote?.session.id === session.id
      ? (restartNote.accountId ?? null)
      : dir && isClaudeProfileHome(getAppEnvironment().getPath('userData'), dir)
        ? basename(dirname(resolve(dir)))
        : null
  const fold = (s: string) => (process.platform === 'win32' ? s.toLowerCase() : s)
  return Boolean(
    id && !saved.some((a) => a.managedAuthRuntime !== 'wsl' && fold(a.id) === fold(id))
  )
}

/** Whether this host, or the WSL distro the pane runs in, can read the transcript. */
export async function isTranscriptAccessible(
  pty: RuntimePtyWorktreeRecord,
  pane: TerminalMcpPaneLaunch,
  transcriptPath: string,
  knownWslDistro: string | null | undefined
): Promise<boolean> {
  const wslDistro = (knownWslDistro ?? pty.wslDistro ?? pane.wslDistro)?.trim() || null
  const isWsl = Boolean(pty.isWsl || pane.wsl || wslDistro)
  if (!isWsl) {
    return access(transcriptPath).then(
      () => true,
      () => false
    )
  }
  if (!wslDistro) {
    return false
  }
  const { toHostReadableTranscriptPath } =
    await import('../../../native-chat/transcript-discovery/host-readable-transcript-path')
  return (
    (await toHostReadableTranscriptPath(transcriptPath, { wslDistro }).catch(() => null)) !== null
  )
}

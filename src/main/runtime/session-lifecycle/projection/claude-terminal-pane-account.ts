import {
  claudeTranscriptConfigDir,
  resolveClaudePaneFolder,
  type ClaudeHostFolders
} from '#shared/agent-accounts/claude/claude-pane-account-folder'
import { conversationAgentOf } from '#shared/agent-session/lifecycle/resume/custom-agent-resume'
import type { AutomaticSwitchTerminalPane } from '../../../providers/accounts/automatic-switch-adapter'
import type { AutomaticTerminalRuntime } from './automatic-terminal-adapters'

/** The account a Claude pane runs on: null is System default, undefined is unknown. */
export function claudeTerminalPaneAccount(
  rt: AutomaticTerminalRuntime,
  pane: Pick<AutomaticSwitchTerminalPane, 'paneKey' | 'session'> & {
    pty: Pick<AutomaticSwitchTerminalPane['pty'], 'ptyId' | 'incarnationId'>
  },
  readHostFolders: () => ClaudeHostFolders,
  identityOnly = false
): string | null | undefined {
  const persisted = rt.persistedPaneAccounts?.match('claude', pane)
  if (persisted?.matched) {
    return persisted.accountId
  }
  if (persisted?.hasRecord && !persisted.sameTerminal) {
    return undefined
  }
  const restarted = !persisted?.sameTerminal && rt.restartedClaudePanes.get(pane.pty.ptyId)
  if (restarted) {
    return !identityOnly || restarted.session.id === pane.session?.id
      ? restarted.accountId
      : undefined
  }
  if (identityOnly || !claudeTranscriptConfigDir(pane.session?.transcriptPath)) {
    return undefined
  }
  const rows = rt
    .getAgentStatusRowsForPane(pane.paneKey)
    .filter((c) => conversationAgentOf(c.agentType) === 'claude')
  if (
    rows.some((row) => row.providerSessionOnly) ||
    // Only the new conversation's own hook proves which folder it runs in.
    (persisted?.sameTerminal && !rows.some((row) => row.providerSession?.id === pane.session?.id))
  ) {
    return undefined
  }
  const folder = resolveClaudePaneFolder(
    pane.session?.transcriptPath,
    rt.store()?.getSettings().claudeManagedAccounts ?? [],
    readHostFolders(),
    process.platform
  )
  return folder?.kind === 'account'
    ? folder.accountId
    : folder?.kind === 'system-default'
      ? null
      : undefined
}

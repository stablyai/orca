import { basename } from 'node:path'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { CodexTerminalUsage } from '../../agent-hooks/server/turns/codex-terminal-usage'
import { getSystemCodexHomePath } from '../../codex/configuration/homes/codex-home-paths'
import { readCodexPaneAccount } from '../../codex/configuration/homes/codex-pane-account-registry'
import { getPtyIdForPaneKey } from '../../pty/pane/key-state'
import type { RunningCodexReport } from '../../rate-limits/service/running-codex-usage'

const SESSION_FILE_ID = /([0-9a-f]{8})-([0-9a-f]{4})-7[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}\.jsonl/i

/** When a conversation began: Codex's ids are UUIDv7, which start with their creation time. */
export function codexConversationStartedAt(sessionFile: string): number | undefined {
  const [, high, low] = SESSION_FILE_ID.exec(basename(sessionFile)) ?? []
  return high && low ? Number.parseInt(high + low, 16) : undefined
}

/** The folder a terminal's Codex was started in. Its session file cannot say: accounts share history. */
export async function codexTerminalUsageReport(
  settings: Pick<GlobalSettings, 'codexManagedAccounts'>,
  { paneKey, sessionFile, limits, readAt }: CodexTerminalUsage
): Promise<RunningCodexReport | null> {
  const ptyId = getPtyIdForPaneKey(paneKey)
  const pane = ptyId ? await readCodexPaneAccount(ptyId) : undefined
  if (pane?.selectionKey !== 'host') {
    return null
  }
  const home =
    pane.accountId === null
      ? pane.homeRoute === 'real-home' && getSystemCodexHomePath()
      : pane.homeRoute === 'account-home' &&
        settings.codexManagedAccounts.find(({ id }) => id === pane.accountId)?.managedHomePath
  return home ? { home, limits, readAt, startedAt: codexConversationStartedAt(sessionFile) } : null
}

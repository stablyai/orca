import {
  getSelectedCodexAccountIdForTarget,
  type CodexAccountSelectionSettings
} from '../../../codex-accounts/account-management/runtime-selection'
import {
  forgetCodexPaneAccount,
  listRecordedCodexPaneAccounts
} from './codex-pane-account-registry'
import type { CodexPaneAccountRecord } from './codex-pane-account-registry-types'

export type StaleCodexPane = {
  ptyId: string
  selectionKey: string
  launchAccountId: string | null
  activeAccountId: string | null
}

// Only account changes need prompts; older runtime homes remain usable.
export function listStaleCodexPanes(args: {
  ptyIds: readonly string[]
  settings: CodexAccountSelectionSettings
}): StaleCodexPane[] {
  const stalePanes: StaleCodexPane[] = []
  const records = listRecordedCodexPaneAccounts(args.ptyIds)
  for (const ptyId of args.ptyIds) {
    const record = records.get(ptyId)
    if (!record) {
      continue
    }
    const activeAccountId = selectedAccountForPane(record, args.settings)
    if (record.accountId !== activeAccountId) {
      const { selectionKey, accountId: launchAccountId } = record
      stalePanes.push({ ptyId, selectionKey, launchAccountId, activeAccountId })
    }
  }
  return stalePanes
}

export function isStaleCodexPaneRecord(
  record: CodexPaneAccountRecord,
  settings: CodexAccountSelectionSettings
): boolean {
  return record.accountId !== selectedAccountForPane(record, settings)
}

export function selectedAccountForPane(
  record: CodexPaneAccountRecord,
  settings: CodexAccountSelectionSettings
): string | null {
  return getSelectedCodexAccountIdForTarget(settings, parseSelectionLaneKey(record.selectionKey))
}

/** Persist dismissal so keeping an old account does not prompt again after restart. */
export function forgetStaleCodexPanes(ptyIds: readonly string[]): void {
  for (const ptyId of ptyIds) {
    forgetCodexPaneAccount(ptyId)
  }
}

function parseSelectionLaneKey(selectionKey: string): {
  runtime: 'host' | 'wsl'
  wslDistro: string | null
} {
  if (!selectionKey.startsWith('wsl:')) {
    return { runtime: 'host', wslDistro: null }
  }
  const distro = selectionKey.slice('wsl:'.length)
  // Decode the default-distro sentinel from getCodexSelectionLaneKey.
  return { runtime: 'wsl', wslDistro: distro === '__default__' ? null : distro }
}

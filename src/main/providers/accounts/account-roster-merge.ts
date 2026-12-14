import { randomUUID } from 'node:crypto'
import type {
  ClaudeManagedAccount,
  CodexManagedAccount
} from '../../../shared/agent-accounts/managed-account-types'
import {
  normalizeManagedAccountDisplayName,
  withManagedAccountDisplayName
} from '../../../shared/agent-accounts/managed-account-display-names'
import { isPendingManagedAccount } from '../../../shared/agent-accounts/pending-managed-account'
import { normalizeProviderAccountOrder } from '../../../shared/agent-accounts/provider-account-order'
import type {
  AccountRosterImportV1Params,
  AccountRosterImportV1Result,
  AccountRosterProviderResult,
  AccountRosterRowOutcome
} from '../../../shared/rpc-contract/accounts/account-roster-import-params'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { readPausedAccountIds } from '../../../shared/settings/paused-accounts'
import { normalizeClaudeRuntimeSelection } from '../../claude-accounts/selection/runtime-selection'
import { normalizeCodexRuntimeSelection } from '../../codex-accounts/account-management/runtime-selection'
import {
  claudeRosterSourceKey,
  codexRosterSourceKey,
  createPendingClaudeAccount,
  createPendingCodexAccount,
  failedRosterProviderResult,
  isHostClaudeAccount,
  isHostCodexAccount,
  matchClaudeRosterTarget,
  matchCodexRosterTarget,
  type RosterMatchOutcome
} from './account-roster-match'

export type AccountRosterMergeStore = {
  getSettings: () => GlobalSettings
  updateSettings: (patch: Partial<GlobalSettings>) => unknown
}

export type AccountRosterMergeDeps = {
  store: AccountRosterMergeStore
  platform?: NodeJS.Platform
  now?: () => number
  newAccountId?: () => string
  claude?: {
    runInQueue: <T>(operation: () => Promise<T>) => Promise<T>
    accountHome: (accountId: string) => string
    getSelectionRevision: () => number
  }
  codex?: {
    runInQueue: <T>(operation: () => Promise<T>) => Promise<T>
    createManagedHome: (accountId: string) => Promise<{ managedHomePath: string }>
    getSelectionRevision: () => number
  }
}

export async function mergeAccountRosterImportV1(
  params: AccountRosterImportV1Params,
  deps: AccountRosterMergeDeps
): Promise<AccountRosterImportV1Result> {
  const platform = deps.platform ?? process.platform
  const newId = deps.newAccountId ?? randomUUID
  const now = deps.now ?? Date.now
  let hostWasEmpty: boolean | null = null
  let switchingApplied = false

  async function mergeSection<
    TRow extends { displayName?: string | null; paused: boolean },
    TAccount extends { id: string; lastAuthenticatedAt: number; signedOutAt?: number }
  >(
    provider: 'claude' | 'codex',
    rows: readonly TRow[],
    selectedIndex: number | null | undefined,
    runInQueue: <T>(operation: () => Promise<T>) => Promise<T>,
    getSelectionRevision: () => number,
    getExisting: (s: GlobalSettings) => readonly TAccount[],
    isHostRow: (account: TAccount) => boolean,
    getActiveHostId: (s: GlobalSettings) => string | null,
    sourceKey: (row: TRow) => string | null,
    matchTarget: (row: TRow, hostRows: readonly TAccount[]) => RosterMatchOutcome<TAccount>,
    createPending: (row: TRow, id: string, ts: number) => Promise<TAccount> | TAccount
  ): Promise<AccountRosterProviderResult> {
    if (platform === 'win32') {
      return failedRosterProviderResult(
        provider,
        rows.length,
        getSelectionRevision(),
        'windowsUnsupported'
      )
    }
    try {
      return await runInQueue(async () => {
        const settings = deps.store.getSettings()
        const existing = getExisting(settings)
        const hostRows = existing.filter(isHostRow)
        const providerWasEmpty = hostRows.length === 0
        const activeHostId = getActiveHostId(settings)
        const ts = now()
        const outcomes: AccountRosterRowOutcome[] = []
        const push = (
          index: number,
          targetAccountId: string | null,
          status: AccountRosterRowOutcome['status'],
          needsSignIn: boolean,
          reason?: AccountRosterRowOutcome['reason']
        ) =>
          outcomes.push({
            provider,
            index,
            targetAccountId,
            status,
            needsSignIn,
            ...(reason ? { reason } : {})
          })
        const seen = new Map<string, string | null>()
        const added: TAccount[] = []
        const addedNames = new Map<string, string>()
        const addedPaused: string[] = []
        for (let index = 0; index < rows.length; index += 1) {
          const row = rows[index]
          const key = sourceKey(row)
          if (!key) {
            push(index, null, 'skipped', false, 'missingIdentity')
            continue
          }
          if (seen.has(key)) {
            push(index, seen.get(key) ?? null, 'skipped', false, 'duplicateInSource')
            continue
          }
          const matched = matchTarget(row, hostRows)
          if (matched.kind === 'conflict') {
            seen.set(key, null)
            push(index, null, 'skipped', false, matched.reason)
            continue
          }
          if (matched.kind === 'match') {
            seen.set(key, matched.account.id)
            push(index, matched.account.id, 'kept', isPendingManagedAccount(matched.account))
            continue
          }
          const id = newId()
          added.push(await createPending(row, id, ts))
          seen.set(key, id)
          const name = normalizeManagedAccountDisplayName(row.displayName)
          if (name) {
            addedNames.set(id, name)
          }
          if (row.paused) {
            addedPaused.push(id)
          }
          push(index, id, 'added', true)
        }
        if (added.length > 0) {
          const existingOrder = normalizeProviderAccountOrder(
            existing,
            settings.providerAccountOrder?.[provider]
          ).map((a) => a.id)
          let nextNames = settings.managedAccountDisplayNames
          for (const [id, name] of addedNames) {
            nextNames = withManagedAccountDisplayName(nextNames, provider, id, name) ?? nextNames
          }
          hostWasEmpty ??=
            !settings.claudeManagedAccounts.some(isHostClaudeAccount) &&
            !settings.codexManagedAccounts.some(isHostCodexAccount)
          const patch: Partial<GlobalSettings> = {
            providerAccountOrder: {
              ...settings.providerAccountOrder,
              [provider]: [...existingOrder, ...added.map((a) => a.id)]
            }
          }
          if (provider === 'claude') {
            patch.claudeManagedAccounts = [
              ...existing,
              ...added
            ] as unknown as ClaudeManagedAccount[]
          } else {
            patch.codexManagedAccounts = [...existing, ...added] as unknown as CodexManagedAccount[]
          }
          if (nextNames !== settings.managedAccountDisplayNames) {
            patch.managedAccountDisplayNames = nextNames
          }
          if (addedPaused.length > 0) {
            patch.pausedAccounts = {
              ...settings.pausedAccounts,
              [provider]: [...readPausedAccountIds(settings, provider), ...addedPaused]
            }
          }
          if (params.automaticAccountSwitching !== undefined && hostWasEmpty && !switchingApplied) {
            patch.automaticAccountSwitching = params.automaticAccountSwitching
            switchingApplied = true
          }
          deps.store.updateSettings(patch)
        }
        return {
          outcomes,
          selectionRevision: getSelectionRevision(),
          selectedTargetAccountId:
            providerWasEmpty && activeHostId === null && typeof selectedIndex === 'number'
              ? (outcomes[selectedIndex]?.targetAccountId ?? null)
              : null
        }
      })
    } catch {
      return failedRosterProviderResult(
        provider,
        rows.length,
        getSelectionRevision(),
        'providerFailed'
      )
    }
  }

  const result: AccountRosterImportV1Result = { automaticAccountSwitchingApplied: false }
  if (params.claude && deps.claude) {
    const claude = deps.claude
    result.claude = await mergeSection(
      'claude',
      params.claude.accounts,
      params.claude.selectedIndex,
      claude.runInQueue,
      claude.getSelectionRevision,
      (s) => s.claudeManagedAccounts,
      isHostClaudeAccount,
      (s) => normalizeClaudeRuntimeSelection(s).host,
      claudeRosterSourceKey,
      matchClaudeRosterTarget,
      (r, id, ts) => createPendingClaudeAccount(r, id, claude.accountHome(id), ts)
    )
  }
  if (params.codex && deps.codex) {
    const codex = deps.codex
    result.codex = await mergeSection(
      'codex',
      params.codex.accounts,
      params.codex.selectedIndex,
      codex.runInQueue,
      codex.getSelectionRevision,
      (s) => s.codexManagedAccounts,
      isHostCodexAccount,
      (s) => normalizeCodexRuntimeSelection(s).host,
      codexRosterSourceKey,
      matchCodexRosterTarget,
      async (r, id, ts) =>
        createPendingCodexAccount(r, id, (await codex.createManagedHome(id)).managedHomePath, ts)
    )
  }
  result.automaticAccountSwitchingApplied = switchingApplied
  return result
}

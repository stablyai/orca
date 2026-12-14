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
  isHostClaudeAccount,
  isHostCodexAccount,
  matchClaudeRosterTarget,
  matchCodexRosterTarget,
  type RosterMatchOutcome
} from './account-roster-projection'

type RosterProviderQueue = {
  runInQueue: <T>(op: () => Promise<T>) => Promise<T>
  getSelectionRevision: () => number
}

export type AccountRosterMergeDeps = {
  store: {
    getSettings: () => GlobalSettings
    updateSettings: (patch: Partial<GlobalSettings>) => unknown
  }
  platform?: NodeJS.Platform
  now?: () => number
  newAccountId?: () => string
  claude?: RosterProviderQueue & { accountHome: (accountId: string) => string }
  codex?: RosterProviderQueue & {
    createManagedHome: (accountId: string) => Promise<{ managedHomePath: string }>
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
    queue: RosterProviderQueue,
    ops: {
      getExisting: (s: GlobalSettings) => readonly TAccount[]
      isHost: (a: TAccount) => boolean
      activeId: (s: GlobalSettings) => string | null
      sourceKey: (r: TRow) => string | null
      match: (r: TRow, hostRows: readonly TAccount[]) => RosterMatchOutcome<TAccount>
      create: (r: TRow, id: string, ts: number) => Promise<TAccount> | TAccount
    }
  ): Promise<AccountRosterProviderResult> {
    const fail = (
      reason: 'windowsUnsupported' | 'providerFailed'
    ): AccountRosterProviderResult => ({
      outcomes: rows.map((_, index) => ({
        provider,
        index,
        targetAccountId: null,
        status: reason === 'windowsUnsupported' ? 'skipped' : 'failed',
        needsSignIn: false,
        reason
      })),
      selectionRevision: queue.getSelectionRevision(),
      selectedTargetAccountId: null
    })
    if (platform === 'win32') {
      return fail('windowsUnsupported')
    }
    try {
      return await queue.runInQueue(async () => {
        const settings = deps.store.getSettings()
        const existing = ops.getExisting(settings)
        const hostRows = existing.filter(ops.isHost)
        const ts = now()
        const outcomes: AccountRosterRowOutcome[] = []
        const addOut = (
          index: number,
          targetAccountId: string | null,
          status: AccountRosterRowOutcome['status'],
          needsSignIn = false,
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
        let nextNames = settings.managedAccountDisplayNames
        const addedPaused: string[] = []
        for (let index = 0; index < rows.length; index += 1) {
          const row = rows[index]
          const key = ops.sourceKey(row)
          const matched = key && !seen.has(key) ? ops.match(row, [...hostRows, ...added]) : null
          if (!key) {
            addOut(index, null, 'skipped', false, 'missingIdentity')
          } else if (seen.has(key)) {
            addOut(index, seen.get(key) ?? null, 'skipped', false, 'duplicateInSource')
          } else if (matched?.kind === 'conflict') {
            seen.set(key, null)
            addOut(index, null, 'skipped', false, matched.reason)
          } else if (matched?.kind === 'match') {
            seen.set(key, matched.account.id)
            const dup = added.some((a) => a.id === matched.account.id)
            addOut(
              index,
              matched.account.id,
              dup ? 'skipped' : 'kept',
              dup ? false : isPendingManagedAccount(matched.account),
              dup ? 'duplicateInSource' : undefined
            )
          } else {
            const id = newId()
            added.push(await ops.create(row, id, ts))
            seen.set(key, id)
            const name = normalizeManagedAccountDisplayName(row.displayName)
            if (name) {
              nextNames = withManagedAccountDisplayName(nextNames, provider, id, name) ?? nextNames
            }
            if (row.paused) {
              addedPaused.push(id)
            }
            addOut(index, id, 'added', true)
          }
        }
        if (added.length > 0) {
          const existingOrder = normalizeProviderAccountOrder(
            existing,
            settings.providerAccountOrder?.[provider]
          ).map((a) => a.id)
          hostWasEmpty ??=
            !settings.claudeManagedAccounts.some(isHostClaudeAccount) &&
            !settings.codexManagedAccounts.some(isHostCodexAccount)
          const applySwitching =
            params.automaticAccountSwitching !== undefined && hostWasEmpty && !switchingApplied
          const patch: Partial<GlobalSettings> = {
            providerAccountOrder: {
              ...settings.providerAccountOrder,
              [provider]: [...existingOrder, ...added.map((a) => a.id)]
            },
            ...(provider === 'claude'
              ? {
                  claudeManagedAccounts: [
                    ...existing,
                    ...added
                  ] as unknown as ClaudeManagedAccount[]
                }
              : {
                  codexManagedAccounts: [...existing, ...added] as unknown as CodexManagedAccount[]
                }),
            ...(nextNames !== settings.managedAccountDisplayNames
              ? { managedAccountDisplayNames: nextNames }
              : {}),
            ...(addedPaused.length > 0
              ? {
                  pausedAccounts: {
                    ...settings.pausedAccounts,
                    [provider]: [...readPausedAccountIds(settings, provider), ...addedPaused]
                  }
                }
              : {}),
            ...(applySwitching
              ? { automaticAccountSwitching: params.automaticAccountSwitching }
              : {})
          }
          deps.store.updateSettings(patch)
          if (applySwitching) {
            switchingApplied = true
          }
        }
        return {
          outcomes,
          selectionRevision: queue.getSelectionRevision(),
          selectedTargetAccountId:
            hostRows.length === 0 &&
            ops.activeId(settings) === null &&
            typeof selectedIndex === 'number'
              ? (outcomes[selectedIndex]?.targetAccountId ?? null)
              : null
        }
      })
    } catch {
      return fail('providerFailed')
    }
  }

  const result: AccountRosterImportV1Result = { automaticAccountSwitchingApplied: false }
  if (params.claude && deps.claude) {
    const { claude } = deps
    result.claude = await mergeSection(
      'claude',
      params.claude.accounts,
      params.claude.selectedIndex,
      claude,
      {
        getExisting: (s) => s.claudeManagedAccounts,
        isHost: isHostClaudeAccount,
        activeId: (s) => normalizeClaudeRuntimeSelection(s).host,
        sourceKey: claudeRosterSourceKey,
        match: matchClaudeRosterTarget,
        create: (r, id, ts) => createPendingClaudeAccount(r, id, claude.accountHome(id), ts)
      }
    )
  }
  if (params.codex && deps.codex) {
    const { codex } = deps
    result.codex = await mergeSection(
      'codex',
      params.codex.accounts,
      params.codex.selectedIndex,
      codex,
      {
        getExisting: (s) => s.codexManagedAccounts,
        isHost: isHostCodexAccount,
        activeId: (s) => normalizeCodexRuntimeSelection(s).host,
        sourceKey: codexRosterSourceKey,
        match: matchCodexRosterTarget,
        create: async (r, id, ts) =>
          createPendingCodexAccount(r, id, (await codex.createManagedHome(id)).managedHomePath, ts)
      }
    )
  }
  return { ...result, automaticAccountSwitchingApplied: switchingApplied }
}

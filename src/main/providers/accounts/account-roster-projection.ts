import type {
  ClaudeManagedAccount,
  CodexManagedAccount
} from '../../../shared/agent-accounts/managed-account-types'
import { getManagedAccountDisplayName } from '../../../shared/agent-accounts/managed-account-display-names'
import { normalizeProviderAccountOrder } from '../../../shared/agent-accounts/provider-account-order'
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import {
  ACCOUNT_ROSTER_MAX_ROWS,
  hasControlChar,
  type AccountRosterImportV1Params,
  type ClaudeRosterImportRow,
  type CodexRosterImportRow
} from '../../../shared/rpc-contract/accounts/account-roster-import-params'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { readPausedAccountIds } from '../../../shared/settings/paused-accounts'
import { normalizeClaudeRuntimeSelection } from '../../claude-accounts/selection/runtime-selection'
import { normalizeCodexRuntimeSelection } from '../../codex-accounts/account-management/runtime-selection'

export type RosterMatchOutcome<TAccount> =
  | { kind: 'match'; account: TAccount }
  | { kind: 'none' }
  | { kind: 'conflict'; reason: 'missingIdentity' | 'identityConflict' | 'ambiguousTarget' }

const trimId = (v: string | null | undefined): string | null => v?.trim() || null
const normEmail = (v: string | null | undefined): string | null => {
  const t = v?.trim()
  return t && t.length <= 254 && t.includes('@') && !hasControlChar(t) ? t.toLowerCase() : null
}

export const isHostClaudeAccount = (a: ClaudeManagedAccount): boolean =>
  a.managedAuthRuntime !== 'wsl'
export const isHostCodexAccount = (a: CodexManagedAccount): boolean =>
  a.managedHomeRuntime !== 'wsl' && !parseWslUncPath(a.managedHomePath)

export const claudeRosterSourceKey = (
  row: Pick<ClaudeRosterImportRow, 'email' | 'organizationUuid'>
): string | null => {
  const email = normEmail(row.email)
  const org = row.organizationUuid?.trim().toLowerCase()
  return email && org ? `${email}\0${org}` : null
}

export const codexRosterSourceKey = (
  row: Pick<CodexRosterImportRow, 'email' | 'workspaceAccountId' | 'providerAccountId'>
): string | null => {
  const email = normEmail(row.email)
  const ws = trimId(row.workspaceAccountId)
  const prov = trimId(row.providerAccountId)
  return email && (ws || prov) ? `${email}\0${ws ?? ''}\0${prov ?? ''}` : null
}

export function matchClaudeRosterTarget(
  row: ClaudeRosterImportRow,
  hostRows: readonly ClaudeManagedAccount[]
): RosterMatchOutcome<ClaudeManagedAccount> {
  const key = claudeRosterSourceKey(row)
  if (!key) {
    return { kind: 'conflict', reason: 'missingIdentity' }
  }
  const m = hostRows.filter(
    (t) =>
      t.organizationUuid &&
      claudeRosterSourceKey({ email: t.email, organizationUuid: t.organizationUuid }) === key
  )
  return m.length > 1
    ? { kind: 'conflict', reason: 'ambiguousTarget' }
    : m[0]
      ? { kind: 'match', account: m[0] }
      : { kind: 'none' }
}

export function matchCodexRosterTarget(
  row: CodexRosterImportRow,
  hostRows: readonly CodexManagedAccount[]
): RosterMatchOutcome<CodexManagedAccount> {
  const email = normEmail(row.email)
  const reqWs = trimId(row.workspaceAccountId)
  const reqProv = trimId(row.providerAccountId)
  if (!email || (!reqWs && !reqProv)) {
    return { kind: 'conflict', reason: 'missingIdentity' }
  }
  const matches: CodexManagedAccount[] = []
  let conflict = false
  for (const t of hostRows) {
    if (normEmail(t.email) !== email) {
      continue
    }
    const tWs = trimId(t.workspaceAccountId)
    const tProv = trimId(t.providerAccountId)
    const both = Boolean(reqWs && tWs && reqProv && tProv)
    if (both && reqWs === tWs && reqProv === tProv) {
      matches.push(t)
    } else if (both && (reqWs === tWs || reqProv === tProv)) {
      conflict = true
    } else if (
      !both &&
      ((reqWs && tWs && reqWs === tWs) ||
        (reqProv && tProv && reqProv === tProv) ||
        (!((reqWs && tWs) || (reqProv && tProv)) && (reqWs ?? reqProv) === (tWs ?? tProv)))
    ) {
      matches.push(t)
    }
  }
  return matches.length > 1
    ? { kind: 'conflict', reason: 'ambiguousTarget' }
    : matches[0]
      ? { kind: 'match', account: matches[0] }
      : conflict
        ? { kind: 'conflict', reason: 'identityConflict' }
        : { kind: 'none' }
}

const basePending = (id: string, email: string, ts: number) => ({
  id,
  email: email.trim(),
  wslDistro: null,
  createdAt: ts,
  updatedAt: ts,
  lastAuthenticatedAt: 0,
  signedOutAt: ts
})

export const createPendingClaudeAccount = (
  row: ClaudeRosterImportRow,
  id: string,
  managedAuthPath: string,
  ts: number
): ClaudeManagedAccount => ({
  ...basePending(id, row.email, ts),
  organizationUuid: row.organizationUuid.trim(),
  organizationName: trimId(row.organizationName),
  managedAuthPath,
  managedAuthRuntime: 'host',
  wslLinuxAuthPath: null,
  authMethod: 'subscription-oauth'
})

export const createPendingCodexAccount = (
  row: CodexRosterImportRow,
  id: string,
  managedHomePath: string,
  ts: number
): CodexManagedAccount => ({
  ...basePending(id, row.email, ts),
  managedHomePath,
  managedHomeRuntime: 'host',
  wslLinuxHomePath: null,
  providerAccountId: trimId(row.providerAccountId),
  workspaceLabel: trimId(row.workspaceLabel),
  workspaceAccountId: trimId(row.workspaceAccountId)
})

function projectProvider<TAccount extends { id: string }, TRow>(
  provider: 'claude' | 'codex',
  settings: GlobalSettings,
  rawAccounts: readonly TAccount[],
  activeId: string | null,
  keyOf: (account: TAccount) => string | null,
  toRow: (account: TAccount, displayName: string | null, paused: boolean) => TRow
): { accounts: TRow[]; selectedIndex: number | null } {
  const ordered = normalizeProviderAccountOrder(
    rawAccounts,
    settings.providerAccountOrder?.[provider]
  )
  const paused = readPausedAccountIds(settings, provider)
  const seen = new Map<string, number>()
  const accounts: TRow[] = []
  let selectedIndex: number | null = null
  for (const account of ordered) {
    if (accounts.length >= ACCOUNT_ROSTER_MAX_ROWS) {
      break
    }
    const key = keyOf(account)
    if (!key) {
      continue
    }
    const existingIdx = seen.get(key)
    if (existingIdx !== undefined) {
      if (account.id === activeId && selectedIndex === null) {
        selectedIndex = existingIdx
      }
      continue
    }
    seen.set(key, accounts.length)
    if (account.id === activeId) {
      selectedIndex = accounts.length
    }
    accounts.push(
      toRow(
        account,
        getManagedAccountDisplayName(settings.managedAccountDisplayNames, provider, account.id) ??
          null,
        paused.has(account.id)
      )
    )
  }
  return { accounts, selectedIndex }
}

/** Metadata-only projection of host-runtime saved accounts; never reads folders, usage, or tokens. */
export function projectAccountRosterImportV1(
  settings: GlobalSettings,
  sections: { claude?: boolean; codex?: boolean; automaticAccountSwitching?: boolean }
): AccountRosterImportV1Params {
  const result: AccountRosterImportV1Params = { version: 1 }
  if (sections.claude) {
    result.claude = projectProvider(
      'claude',
      settings,
      settings.claudeManagedAccounts.filter(isHostClaudeAccount),
      normalizeClaudeRuntimeSelection(settings).host,
      (a) =>
        a.organizationUuid
          ? claudeRosterSourceKey({ email: a.email, organizationUuid: a.organizationUuid })
          : null,
      (a, displayName, paused) => ({
        email: a.email.trim(),
        organizationUuid: a.organizationUuid!.trim(),
        organizationName: trimId(a.organizationName),
        displayName,
        paused
      })
    )
  }
  if (sections.codex) {
    result.codex = projectProvider(
      'codex',
      settings,
      settings.codexManagedAccounts.filter(isHostCodexAccount),
      normalizeCodexRuntimeSelection(settings).host,
      codexRosterSourceKey,
      (a, displayName, paused) => ({
        email: a.email.trim(),
        workspaceAccountId: trimId(a.workspaceAccountId),
        providerAccountId: trimId(a.providerAccountId),
        workspaceLabel: trimId(a.workspaceLabel),
        displayName,
        paused
      })
    )
  }
  if (
    sections.automaticAccountSwitching &&
    typeof settings.automaticAccountSwitching === 'boolean'
  ) {
    result.automaticAccountSwitching = settings.automaticAccountSwitching
  }
  return result
}

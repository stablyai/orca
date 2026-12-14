import type {
  ClaudeManagedAccount,
  CodexManagedAccount
} from '../../../shared/agent-accounts/managed-account-types'
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import {
  hasControlChar,
  type AccountRosterProviderResult,
  type AccountRosterRowOutcome,
  type ClaudeRosterImportRow,
  type CodexRosterImportRow
} from '../../../shared/rpc-contract/accounts/account-roster-import-params'

export type RosterMatchOutcome<TAccount> =
  | { kind: 'match'; account: TAccount }
  | { kind: 'none' }
  | { kind: 'conflict'; reason: 'missingIdentity' | 'identityConflict' | 'ambiguousTarget' }

export const trimRosterId = (v: string | null | undefined): string | null => v?.trim() || null
const trimUuid = (v: string | null | undefined): string | null => v?.trim().toLowerCase() || null

export const normalizeRosterEmail = (value: string | null | undefined): string | null => {
  const trimmed = value?.trim()
  return trimmed && trimmed.length <= 254 && trimmed.includes('@') && !hasControlChar(trimmed)
    ? trimmed.toLowerCase()
    : null
}

export const isHostClaudeAccount = (a: ClaudeManagedAccount): boolean =>
  a.managedAuthRuntime !== 'wsl'
export const isHostCodexAccount = (a: CodexManagedAccount): boolean =>
  a.managedHomeRuntime !== 'wsl' && !parseWslUncPath(a.managedHomePath)

export const failedRosterProviderResult = (
  provider: 'claude' | 'codex',
  count: number,
  selectionRevision: number,
  reason: 'windowsUnsupported' | 'providerFailed'
): AccountRosterProviderResult => {
  const status: AccountRosterRowOutcome['status'] =
    reason === 'windowsUnsupported' ? 'skipped' : 'failed'
  return {
    outcomes: Array.from({ length: count }, (_, index) => ({
      provider,
      index,
      targetAccountId: null,
      status,
      needsSignIn: false,
      reason
    })),
    selectionRevision,
    selectedTargetAccountId: null
  }
}

export const claudeRosterSourceKey = (
  row: Pick<ClaudeRosterImportRow, 'email' | 'organizationUuid'>
): string | null => {
  const email = normalizeRosterEmail(row.email)
  const org = trimUuid(row.organizationUuid)
  return email && org ? `${email}\0${org}` : null
}

export const codexRosterSourceKey = (
  row: Pick<CodexRosterImportRow, 'email' | 'workspaceAccountId' | 'providerAccountId'>
): string | null => {
  const email = normalizeRosterEmail(row.email)
  const ws = trimRosterId(row.workspaceAccountId)
  const prov = trimRosterId(row.providerAccountId)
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
  const matches = hostRows.filter(
    (t) =>
      t.organizationUuid &&
      claudeRosterSourceKey({ email: t.email, organizationUuid: t.organizationUuid }) === key
  )
  return matches.length > 1
    ? { kind: 'conflict', reason: 'ambiguousTarget' }
    : matches.length === 1
      ? { kind: 'match', account: matches[0] }
      : { kind: 'none' }
}

export function matchCodexRosterTarget(
  row: CodexRosterImportRow,
  hostRows: readonly CodexManagedAccount[]
): RosterMatchOutcome<CodexManagedAccount> {
  const email = normalizeRosterEmail(row.email)
  const reqWs = trimRosterId(row.workspaceAccountId)
  const reqProv = trimRosterId(row.providerAccountId)
  if (!email || (!reqWs && !reqProv)) {
    return { kind: 'conflict', reason: 'missingIdentity' }
  }
  const matches: CodexManagedAccount[] = []
  let sawConflict = false
  for (const target of hostRows) {
    if (normalizeRosterEmail(target.email) !== email) {
      continue
    }
    const tWs = trimRosterId(target.workspaceAccountId)
    const tProv = trimRosterId(target.providerAccountId)
    if (reqWs && tWs && reqProv && tProv) {
      if (reqWs === tWs && reqProv === tProv) {
        matches.push(target)
      } else if (reqWs === tWs || reqProv === tProv) {
        sawConflict = true
      }
    } else if (
      (reqWs && tWs && reqWs === tWs) ||
      (reqProv && tProv && reqProv === tProv) ||
      (!((reqWs && tWs) || (reqProv && tProv)) && (reqWs ?? reqProv) === (tWs ?? tProv))
    ) {
      matches.push(target)
    }
  }
  return matches.length > 1
    ? { kind: 'conflict', reason: 'ambiguousTarget' }
    : matches.length === 1
      ? { kind: 'match', account: matches[0] }
      : sawConflict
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
  organizationName: trimRosterId(row.organizationName),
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
  providerAccountId: trimRosterId(row.providerAccountId),
  workspaceLabel: trimRosterId(row.workspaceLabel),
  workspaceAccountId: trimRosterId(row.workspaceAccountId)
})

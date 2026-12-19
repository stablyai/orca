import { resolve } from 'node:path'
import { resolveAntigravityLogin } from '../native-account-match'
import type { AntigravityAccountVault, StoredAntigravityAccount } from '../native-account-store'
import {
  parseAntigravityNativeCredential,
  type AntigravityNativeCredential
} from '../native-credential-codec'
import * as slots from '../native-credential-slot'
import * as creds from './antigravity-profile-credentials'
import * as paths from './antigravity-profile-paths'
import * as setup from './antigravity-profile-setup'

export type AntigravityVaultMigrationAction =
  | { kind: 'seed'; accountId: string; slot: slots.AntigravityCredentialSlot }
  | { kind: 'covered-by-system-default'; accountId: string; strongMatch: boolean }
  | { kind: 'ambiguous-external-match'; accountId: string }
  | { kind: 'already-seeded'; accountId: string }
  | { kind: 'skipped-invalid'; accountId: string; reason: string }

type VaultPlanBase = {
  vault: Pick<AntigravityAccountVault, 'accounts' | 'selectedAccountId'>
  systemDefaultLogin: AntigravityNativeCredential | null
  parseCredential?: typeof parseAntigravityNativeCredential
}

const errMsg = (error: unknown) => (error instanceof Error ? error.message : String(error))

function dupIdSet(accounts: readonly StoredAntigravityAccount[]): Set<string> {
  const [seen, dups] = [new Set<string>(), new Set<string>()]
  for (const { id } of accounts) {
    if (!paths.isValidAntigravityAccountId(id)) {
      continue
    }
    const k = id.toLowerCase()
    ;(seen.has(k) ? dups : seen).add(k)
  }
  return dups
}

/** Pure planner: seeds non-overlapping vault accounts and routes matching logins via System Default. */
export function planAntigravityVaultMigration(
  input: VaultPlanBase & { existingProfileAccountIds?: ReadonlySet<string> }
) {
  const {
    vault,
    systemDefaultLogin,
    existingProfileAccountIds: existing = new Set<string>()
  } = input
  const parse = input.parseCredential ?? parseAntigravityNativeCredential
  const dups = dupIdSet(vault.accounts)
  const parsedById = new Map<string, AntigravityNativeCredential>()
  const parsedByRaw = new Map<string, AntigravityNativeCredential>()
  const validAccounts: StoredAntigravityAccount[] = []
  for (const account of vault.accounts) {
    if (!paths.isValidAntigravityAccountId(account.id) || dups.has(account.id.toLowerCase())) {
      continue
    }
    try {
      const parsed = parse(account.credentials)
      parsedById.set(account.id, parsed)
      parsedByRaw.set(account.credentials, parsed)
      validAccounts.push(account)
    } catch {
      // Invalid credentials are recorded below as skipped-invalid without aborting matching.
    }
  }
  const cachedParse = (raw: string) => parsedByRaw.get(raw) ?? parse(raw)
  const res =
    systemDefaultLogin && validAccounts.length > 0
      ? resolveAntigravityLogin(validAccounts, systemDefaultLogin, cachedParse)
      : { status: 'none' as const }
  const coveredIds = new Set(
    res.status === 'match'
      ? [res.account.id]
      : res.status === 'ambiguous' && res.strong
        ? res.matches.map((a) => a.id)
        : []
  )
  const ambiguousIds = new Set(
    res.status === 'ambiguous' && !res.strong ? res.matches.map((a) => a.id) : []
  )
  const strongMatch = res.status !== 'none' && res.strong
  const entries: AntigravityVaultMigrationAction[] = vault.accounts.map((a) => {
    const bad = !paths.isValidAntigravityAccountId(a.id)
      ? 'invalid-account-id'
      : dups.has(a.id.toLowerCase())
        ? 'duplicate-account-id'
        : !parsedById.has(a.id)
          ? 'invalid-credential'
          : null
    if (bad) {
      return { kind: 'skipped-invalid', accountId: a.id, reason: bad }
    }
    if (coveredIds.has(a.id)) {
      return { kind: 'covered-by-system-default', accountId: a.id, strongMatch }
    }
    if (ambiguousIds.has(a.id)) {
      return { kind: 'ambiguous-external-match', accountId: a.id }
    }
    if (existing.has(a.id)) {
      return { kind: 'already-seeded', accountId: a.id }
    }
    return {
      kind: 'seed',
      accountId: a.id,
      slot: slots.antigravityCredentialSlotOf(parsedById.get(a.id)!)
    }
  })
  const ids = (k: AntigravityVaultMigrationAction['kind']) =>
    entries.filter((e) => e.kind === k).map((e) => e.accountId)
  return {
    entries,
    coveredBySystemDefaultIds: ids('covered-by-system-default'),
    ambiguousExternalMatchIds: ids('ambiguous-external-match'),
    toSeedIds: ids('seed'),
    alreadySeededIds: ids('already-seeded')
  }
}

/** Idempotently seeds non-overlapping vault accounts into isolated profiles while preserving the vault. */
export async function migrateAntigravityVaultToProfiles(
  input: VaultPlanBase & { userDataDir: string; userHome: string; platform?: NodeJS.Platform }
) {
  const { userDataDir, userHome, vault, systemDefaultLogin, platform, parseCredential } = input
  const parse = parseCredential ?? parseAntigravityNativeCredential
  await paths.assertContainedNonSymlinkPath(
    resolve(userDataDir),
    paths.antigravityProfilesRoot(userDataDir)
  )
  const dups = dupIdSet(vault.accounts)
  const existing = new Set<string>()
  const inspectFailed = new Set<string>()
  const recoverySlot = new Map<string, slots.AntigravityCredentialSlot>()
  const failed: { accountId: string; error: string }[] = []

  for (const { id } of vault.accounts) {
    if (!paths.isValidAntigravityAccountId(id)) {
      continue
    }
    if (dups.has(id.toLowerCase())) {
      inspectFailed.add(id)
      failed.push({ accountId: id, error: `Case-insensitive duplicate account ID: ${id}` })
      continue
    }
    try {
      const s = await creds.inspectManagedProfileCredentialState({
        userDataDir,
        accountId: id,
        parseCredential: parse
      })
      if (s.kind === 'complete') {
        existing.add(id)
      } else if (s.kind !== 'absent') {
        recoverySlot.set(id, s.slot)
      }
    } catch (error) {
      inspectFailed.add(id)
      failed.push({ accountId: id, error: errMsg(error) })
    }
  }

  const plan = planAntigravityVaultMigration({
    vault,
    systemDefaultLogin,
    existingProfileAccountIds: existing,
    parseCredential: parse
  })
  const slotById = new Map<string, slots.AntigravityCredentialSlot>()
  for (const e of plan.entries) {
    if (e.kind !== 'seed' || inspectFailed.has(e.accountId)) {
      continue
    }
    const prevSlot = recoverySlot.get(e.accountId)
    if (prevSlot && prevSlot !== e.slot) {
      failed.push({
        accountId: e.accountId,
        error: `Conflicting profile state: ${prevSlot} vs ${e.slot}`
      })
      continue
    }
    slotById.set(e.accountId, e.slot)
  }

  const externalBridge =
    slotById.size > 0
      ? await setup.scanExternalAntigravityBridgeSources(userHome, platform ?? process.platform)
      : undefined
  const [seededIds, alreadySeededIds, seenWarnings] = [
    [] as string[],
    [...plan.alreadySeededIds],
    new Set<string>()
  ]

  for (const account of vault.accounts) {
    const expectedSlot = slotById.get(account.id)
    if (!expectedSlot) {
      continue
    }
    try {
      const prep = await setup.prepareAntigravityProfile({
        userDataDir,
        accountId: account.id,
        userHome,
        platform,
        externalBridge
      })
      prep.warnings.forEach((w) => seenWarnings.add(w))
      const res = await creds.reconcileManagedProfileCredential({
        userDataDir,
        accountId: account.id,
        credentials: account.credentials,
        expectedSlot,
        userHome,
        parseCredential: parse
      })
      ;(res.outcome === 'already-seeded' ? alreadySeededIds : seededIds).push(account.id)
    } catch (error) {
      failed.push({ accountId: account.id, error: errMsg(error) })
    }
  }

  return {
    plan,
    seededIds,
    coveredBySystemDefaultIds: plan.coveredBySystemDefaultIds,
    ambiguousExternalMatchIds: plan.ambiguousExternalMatchIds,
    alreadySeededIds,
    warnings: [...seenWarnings],
    failed
  }
}

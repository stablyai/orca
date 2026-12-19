import { join } from 'node:path'
import { lstatIfPresent } from '../../filesystem/merged-directory-link'
import { resolveAntigravityLogin } from '../native-account-match'
import type { AntigravityAccountVault } from '../native-account-store'
import {
  parseAntigravityNativeCredential,
  type AntigravityNativeCredential
} from '../native-credential-codec'
import * as slots from '../native-credential-slot'
import * as paths from './antigravity-profile-paths'
import {
  prepareAntigravityProfile,
  seedManagedProfileCredential
} from './antigravity-profile-setup'

export type AntigravityVaultMigrationAction =
  | { kind: 'seed'; accountId: string; slot: slots.AntigravityCredentialSlot }
  | { kind: 'covered-by-system-default'; accountId: string; strongMatch: boolean }
  | { kind: 'already-seeded'; accountId: string }
  | { kind: 'skipped-invalid'; accountId: string; reason: string }

/** Pure planner: seeds non-overlapping vault accounts and routes matching logins via System Default. */
export function planAntigravityVaultMigration(input: {
  vault: Pick<AntigravityAccountVault, 'accounts' | 'selectedAccountId'>
  systemDefaultLogin: AntigravityNativeCredential | null
  existingProfileAccountIds?: ReadonlySet<string>
  parseCredential?: typeof parseAntigravityNativeCredential
}) {
  const {
    vault,
    systemDefaultLogin,
    existingProfileAccountIds: existing = new Set<string>()
  } = input
  const parse = input.parseCredential ?? parseAntigravityNativeCredential
  const res =
    systemDefaultLogin && vault.accounts.length > 0
      ? resolveAntigravityLogin(vault.accounts, systemDefaultLogin, parse)
      : { status: 'none' as const }
  const overlapIds = new Set(
    res.status === 'match'
      ? [res.account.id]
      : res.status === 'ambiguous'
        ? res.matches.map((a) => a.id)
        : []
  )
  const strongMatch = res.status !== 'none' && res.strong
  const entries: AntigravityVaultMigrationAction[] = vault.accounts.map((a) => {
    if (!paths.isValidAntigravityAccountId(a.id)) {
      return { kind: 'skipped-invalid', accountId: a.id, reason: 'invalid-account-id' }
    }
    if (existing.has(a.id) || overlapIds.has(a.id)) {
      return existing.has(a.id)
        ? { kind: 'already-seeded', accountId: a.id }
        : { kind: 'covered-by-system-default', accountId: a.id, strongMatch }
    }
    try {
      return {
        kind: 'seed',
        accountId: a.id,
        slot: slots.antigravityCredentialSlotOf(parse(a.credentials))
      }
    } catch {
      return { kind: 'skipped-invalid', accountId: a.id, reason: 'invalid-credential' }
    }
  })
  const ids = (k: AntigravityVaultMigrationAction['kind']) =>
    entries.filter((e) => e.kind === k).map((e) => e.accountId)
  return {
    entries,
    coveredBySystemDefaultIds: ids('covered-by-system-default'),
    toSeedIds: ids('seed'),
    alreadySeededIds: ids('already-seeded')
  }
}

/** Idempotently seeds non-overlapping vault accounts into isolated profiles while preserving the vault. */
export async function migrateAntigravityVaultToProfiles(input: {
  userDataDir: string
  userHome: string
  vault: Pick<AntigravityAccountVault, 'accounts' | 'selectedAccountId'>
  systemDefaultLogin: AntigravityNativeCredential | null
  platform?: NodeJS.Platform
  parseCredential?: typeof parseAntigravityNativeCredential
}) {
  const { userDataDir, userHome, vault, systemDefaultLogin, platform, parseCredential } = input
  const existing = new Set<string>()
  for (const { id } of vault.accounts) {
    if (!paths.isValidAntigravityAccountId(id)) {
      continue
    }
    const appDir = paths.antigravityProfileAppDataDir(paths.antigravityProfileDir(userDataDir, id))
    const infos = await Promise.all(
      [slots.ANTIGRAVITY_LEGACY_TOKEN_FILE, slots.ANTIGRAVITY_UNIFIED_TOKEN_FILE].map((n) =>
        lstatIfPresent(join(appDir, n)).catch(() => null)
      )
    )
    if (infos.some((info) => info?.isFile() && !info.isSymbolicLink())) {
      existing.add(id)
    }
  }
  const plan = planAntigravityVaultMigration({
    vault,
    systemDefaultLogin,
    existingProfileAccountIds: existing,
    parseCredential
  })
  const seededIds: string[] = []
  const failed: { accountId: string; error: string }[] = []
  for (const account of vault.accounts.filter((a) => plan.toSeedIds.includes(a.id))) {
    try {
      await prepareAntigravityProfile({ userDataDir, accountId: account.id, userHome, platform })
      await seedManagedProfileCredential({
        userDataDir,
        accountId: account.id,
        credentials: account.credentials,
        userHome
      })
      seededIds.push(account.id)
    } catch (error) {
      failed.push({
        accountId: account.id,
        error: error instanceof Error ? error.message : String(error)
      })
    }
  }
  return {
    plan,
    seededIds,
    coveredBySystemDefaultIds: plan.coveredBySystemDefaultIds,
    alreadySeededIds: plan.alreadySeededIds,
    failed
  }
}

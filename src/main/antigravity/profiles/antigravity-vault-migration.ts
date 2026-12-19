import * as fs from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { lstatIfPresent } from '../../filesystem/merged-directory-link'
import { resolveAntigravityLogin } from '../native-account-match'
import type { AntigravityAccountVault, StoredAntigravityAccount } from '../native-account-store'
import {
  parseAntigravityNativeCredential,
  type AntigravityNativeCredential
} from '../native-credential-codec'
import * as slots from '../native-credential-slot'
import { readAntigravityCredentialFile } from '../native-file-credentials'
import * as paths from './antigravity-profile-paths'
import {
  completeManagedProfileUnifiedFlag,
  prepareAntigravityProfile,
  scanExternalAntigravityBridgeSources,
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
  const parsedById = new Map<string, AntigravityNativeCredential>()
  const parsedByRaw = new Map<string, AntigravityNativeCredential>()
  const validAccounts: StoredAntigravityAccount[] = []
  for (const account of vault.accounts) {
    if (!paths.isValidAntigravityAccountId(account.id)) {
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
    const parsed = parsedById.get(a.id)
    if (!parsed) {
      return { kind: 'skipped-invalid', accountId: a.id, reason: 'invalid-credential' }
    }
    if (existing.has(a.id)) {
      return { kind: 'already-seeded', accountId: a.id }
    }
    if (overlapIds.has(a.id)) {
      return { kind: 'covered-by-system-default', accountId: a.id, strongMatch }
    }
    return { kind: 'seed', accountId: a.id, slot: slots.antigravityCredentialSlotOf(parsed) }
  })
  const coveredBySystemDefaultIds: string[] = []
  const toSeedIds: string[] = []
  const alreadySeededIds: string[] = []
  for (const e of entries) {
    if (e.kind === 'covered-by-system-default') {
      coveredBySystemDefaultIds.push(e.accountId)
    } else if (e.kind === 'seed') {
      toSeedIds.push(e.accountId)
    } else if (e.kind === 'already-seeded') {
      alreadySeededIds.push(e.accountId)
    }
  }
  return { entries, coveredBySystemDefaultIds, toSeedIds, alreadySeededIds }
}

type ExistingSeedState =
  | 'complete'
  | 'recover-unified-flag'
  | 'recover-legacy-stray-flag'
  | 'absent'

const isRegularFile = (info: Awaited<ReturnType<typeof lstatIfPresent>>): boolean =>
  Boolean(info && !info.isSymbolicLink() && info.isFile())

async function inspectProfileSeedState(
  userDataDir: string,
  accountId: string,
  parse: typeof parseAntigravityNativeCredential
): Promise<ExistingSeedState> {
  const baseDir = resolve(userDataDir)
  const profileDir = paths.antigravityProfileDir(userDataDir, accountId)
  const appDir = paths.antigravityProfileAppDataDir(profileDir)
  await paths.assertContainedNonSymlinkPath(baseDir, appDir)
  const [legacyPath, unifiedPath, flagPath] = slots.ANTIGRAVITY_LOGIN_FILES.map((n) =>
    join(appDir, n)
  )
  const [legacyInfo, unifiedInfo, flagInfo] = await Promise.all([
    lstatIfPresent(legacyPath),
    lstatIfPresent(unifiedPath),
    lstatIfPresent(flagPath)
  ])
  for (const [p, info] of [
    [legacyPath, legacyInfo],
    [unifiedPath, unifiedInfo],
    [flagPath, flagInfo]
  ] as const) {
    if (info && !isRegularFile(info)) {
      throw new paths.AntigravityProfilePathError(`Refusing non-regular credential target: ${p}`)
    }
  }
  const hasUnified = isRegularFile(unifiedInfo) && unifiedInfo!.size > 0n
  const hasLegacy = isRegularFile(legacyInfo) && legacyInfo!.size > 0n
  const hasFlag = isRegularFile(flagInfo)
  if (hasUnified && hasFlag) {
    return 'complete'
  }
  if (hasLegacy && !hasFlag) {
    return 'complete'
  }
  if (hasUnified && !hasFlag) {
    const raw = await readAntigravityCredentialFile(unifiedPath).catch(() => null)
    try {
      if (raw && slots.antigravityCredentialSlotOf(parse(raw)) === 'unified') {
        return 'recover-unified-flag'
      }
    } catch {
      // Corrupt token file will be cleanly re-seeded.
    }
  }
  if (hasLegacy && hasFlag && !hasUnified) {
    const raw = await readAntigravityCredentialFile(legacyPath).catch(() => null)
    try {
      if (raw && slots.antigravityCredentialSlotOf(parse(raw)) === 'legacy') {
        return 'recover-legacy-stray-flag'
      }
    } catch {
      // Corrupt token file will be cleanly re-seeded.
    }
  }
  return 'absent'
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
  const parse = parseCredential ?? parseAntigravityNativeCredential
  const root = paths.antigravityProfilesRoot(userDataDir)
  await paths.assertContainedNonSymlinkPath(resolve(userDataDir), root)

  const existing = new Set<string>()
  const inspectFailed = new Set<string>()
  const recoveryState = new Map<string, 'recover-unified-flag' | 'recover-legacy-stray-flag'>()
  const failed: { accountId: string; error: string }[] = []

  for (const { id } of vault.accounts) {
    if (!paths.isValidAntigravityAccountId(id)) {
      continue
    }
    try {
      const state = await inspectProfileSeedState(userDataDir, id, parse)
      if (state === 'complete') {
        existing.add(id)
      } else if (state !== 'absent') {
        recoveryState.set(id, state)
      }
    } catch (error) {
      inspectFailed.add(id)
      failed.push({
        accountId: id,
        error: error instanceof Error ? error.message : String(error)
      })
    }
  }

  const plan = planAntigravityVaultMigration({
    vault,
    systemDefaultLogin,
    existingProfileAccountIds: existing,
    parseCredential: parse
  })
  const toSeedSet = new Set(plan.toSeedIds.filter((id) => !inspectFailed.has(id)))
  const externalBridge =
    toSeedSet.size > 0
      ? await scanExternalAntigravityBridgeSources(userHome, platform ?? process.platform)
      : undefined
  const seededIds: string[] = []
  const slotById = new Map(
    plan.entries
      .filter(
        (e): e is Extract<AntigravityVaultMigrationAction, { kind: 'seed' }> => e.kind === 'seed'
      )
      .map((e) => [e.accountId, e.slot])
  )

  for (const account of vault.accounts) {
    if (!toSeedSet.has(account.id)) {
      continue
    }
    try {
      const { appDataDir } = await prepareAntigravityProfile({
        userDataDir,
        accountId: account.id,
        userHome,
        platform,
        externalBridge
      })
      const recovery = recoveryState.get(account.id)
      const targetSlot = slotById.get(account.id)
      if (recovery === 'recover-unified-flag' && targetSlot === 'unified') {
        await completeManagedProfileUnifiedFlag({ userDataDir, accountId: account.id, userHome })
      } else if (recovery === 'recover-legacy-stray-flag' && targetSlot === 'legacy') {
        await fs.rm(join(appDataDir, slots.ANTIGRAVITY_UNIFIED_SESSION_FILE), { force: true })
      } else {
        await seedManagedProfileCredential({
          userDataDir,
          accountId: account.id,
          credentials: account.credentials,
          userHome
        })
      }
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

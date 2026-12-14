import { lstatSync, mkdirSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { join, sep } from 'node:path'
import { parse, stringify } from 'smol-toml'
import type {
  AccountRosterProviderResult,
  AccountRosterRowOutcome,
  DevinRosterImportRow,
  UsageKeyImportOutcome,
  UsageKeysImportParams
} from '../../../shared/rpc-contract/accounts/account-roster-import-params'
import { writeSecureFile } from '../../../shared/secure-storage/secure-file'
import type { ManagedDataAccountService } from '../../managed-data-accounts/service'
import { readMiniMaxApiKey, saveMiniMaxApiKeyIfAbsent } from '../../minimax/minimax-api-key-store'
import {
  readZcodePlanApiKey,
  saveZcodePlanApiKeyIfAbsent
} from '../../zcode/zcode-plan-api-key-store'

const MAX_TOML_BYTES = 16 * 1024 * 1024
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

const orNullOnEnoent = <T>(fn: () => T): T | null => {
  try {
    return fn()
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return null
    }
    throw error
  }
}

function readActiveDevinKey(profileDir: string): string | null {
  const realProfile = orNullOnEnoent(() => realpathSync(profileDir))
  if (!realProfile) {
    return null
  }
  const filePath = join(profileDir, 'data', 'devin', 'credentials.toml')
  for (const [p, wantFile] of [
    [join(profileDir, 'data'), false],
    [join(profileDir, 'data', 'devin'), false],
    [filePath, true]
  ] as const) {
    const st = orNullOnEnoent(() => lstatSync(p))
    if (!st) {
      return null
    }
    if (
      st.isSymbolicLink() ||
      (wantFile ? !st.isFile() || st.size > MAX_TOML_BYTES : !st.isDirectory())
    ) {
      throw new Error('Unsafe Devin credential path.')
    }
  }
  if (!realpathSync(filePath).startsWith(realProfile + sep)) {
    throw new Error('Unsafe Devin credential path.')
  }
  const parsed = parse(readFileSync(filePath, 'utf8')) as Record<string, unknown>
  const key = typeof parsed.windsurf_api_key === 'string' ? parsed.windsurf_api_key.trim() : ''
  return key || null
}

/** Desktop-main-only projection of saved static usage keys and the active non-signed-out Devin profile. */
export async function projectUsageKeysAndDevinV1(deps: {
  readMiniMaxApiKey?: () => Promise<string | null>
  readZcodePlanApiKey?: () => Promise<string | null>
  devinService?: Pick<ManagedDataAccountService, 'list' | 'runRosterOp'>
  pausedDevinIds?: ReadonlySet<string>
  sections: { minimax?: boolean; zcodePlan?: boolean; devin?: boolean }
}): Promise<{
  usageKeys?: UsageKeysImportParams
  devin?: { accounts: DevinRosterImportRow[]; selectedIndex: number | null }
}> {
  const usageKeys: UsageKeysImportParams = {}
  const readMm = deps.readMiniMaxApiKey ?? readMiniMaxApiKey
  const readZai = deps.readZcodePlanApiKey ?? readZcodePlanApiKey
  if (deps.sections.minimax) {
    const key = (await readMm())?.trim()
    if (key) {
      usageKeys.minimaxApiKey = key
    }
  }
  if (deps.sections.zcodePlan) {
    const key = (await readZai())?.trim()
    if (key) {
      usageKeys.zcodePlanApiKey = key
    }
  }
  let devin: { accounts: DevinRosterImportRow[]; selectedIndex: number | null } | undefined
  if (deps.sections.devin && deps.devinService) {
    const devinService = deps.devinService
    devin = await devinService.runRosterOp(async ({ root, assertOwned }) => {
      const state = devinService.list('devin')
      const activeId = state.activeAccountId?.toLowerCase()
      const active = activeId
        ? state.accounts.find((a) => a.id.toLowerCase() === activeId && !a.signedOutAt)
        : undefined
      if (!active) {
        return undefined
      }
      const id = active.id.toLowerCase()
      const dir = join(root, 'devin', id)
      if (!orNullOnEnoent(() => (assertOwned(dir), true))) {
        return undefined
      }
      const key = readActiveDevinKey(dir)
      if (!key) {
        return undefined
      }
      const paused = Array.from(deps.pausedDevinIds ?? []).some((p) => p.toLowerCase() === id)
      return {
        accounts: [{ id, label: active.label, paused, windsurfApiKey: key }],
        selectedIndex: 0
      }
    })
  }
  return {
    ...(Object.keys(usageKeys).length > 0 ? { usageKeys } : {}),
    ...(devin ? { devin } : {})
  }
}

export type StaticUsageKeySlot = {
  saveIfAbsent: (
    apiKey: string
  ) => Promise<{ status: 'added' | 'occupied'; protection: string | null }>
  invalidateCache: () => void
}

export const createHostUsageKeySlots = (rateLimits: {
  invalidateMiniMaxCredentialState: () => void
  invalidateZcodeCredentialState: () => void
}): { minimax: StaticUsageKeySlot; zcodePlan: StaticUsageKeySlot } => ({
  minimax: {
    saveIfAbsent: saveMiniMaxApiKeyIfAbsent,
    invalidateCache: () => rateLimits.invalidateMiniMaxCredentialState()
  },
  zcodePlan: {
    saveIfAbsent: saveZcodePlanApiKeyIfAbsent,
    invalidateCache: () => rateLimits.invalidateZcodeCredentialState()
  }
})

/** Create-only serialized import of MiniMax and Z.AI API keys without triggering usage refreshes. */
export async function importUsageKeysV1(
  usageKeys: UsageKeysImportParams,
  deps: { hasUsagePoller: boolean; minimax?: StaticUsageKeySlot; zcodePlan?: StaticUsageKeySlot }
): Promise<{ minimax?: UsageKeyImportOutcome; zcodePlan?: UsageKeyImportOutcome }> {
  const run = async (
    apiKey: string | null | undefined,
    slot: StaticUsageKeySlot | undefined
  ): Promise<UsageKeyImportOutcome | undefined> => {
    if (!apiKey) {
      return undefined
    }
    if (!deps.hasUsagePoller || !slot) {
      return { status: 'skipped', reason: 'noUsagePoller' }
    }
    try {
      const res = await slot.saveIfAbsent(apiKey)
      if (res.status === 'occupied') {
        return { status: 'kept', protection: res.protection, reason: 'occupied' }
      }
      slot.invalidateCache()
      return { status: 'added', protection: res.protection }
    } catch {
      return { status: 'failed', reason: 'providerFailed' }
    }
  }
  const minimax = await run(usageKeys.minimaxApiKey, deps.minimax)
  const zcodePlan = await run(usageKeys.zcodePlanApiKey, deps.zcodePlan)
  return { ...(minimax ? { minimax } : {}), ...(zcodePlan ? { zcodePlan } : {}) }
}

function isProvenUnregistered(
  service: Pick<ManagedDataAccountService, 'list'>,
  id: string
): boolean {
  try {
    return !service.list('devin').accounts.some((a) => a.id.toLowerCase() === id)
  } catch (error) {
    return (error as NodeJS.ErrnoException)?.code === 'ENOENT'
  }
}

/** Create-only serialized import of static Devin API-key profiles into isolated managed-data directories. */
export async function importDevinStaticProfilesV1(
  section: { accounts: readonly DevinRosterImportRow[]; selectedIndex?: number | null },
  deps: {
    service: Pick<ManagedDataAccountService, 'list' | 'runRosterOp'>
    applyPause?: (accountId: string) => void
    now?: () => number
  }
): Promise<AccountRosterProviderResult> {
  const now = deps.now ?? Date.now
  return deps.service.runRosterOp(async ({ root, assertOwned, persist }) => {
    const state = deps.service.list('devin')
    const wasEmpty = state.accounts.length === 0
    const accounts = [...state.accounts]
    const seen = new Map<string, string | null>()
    const createdDirs: { id: string; dir: string }[] = []
    const outcomes: AccountRosterRowOutcome[] = []
    const push = (
      index: number,
      targetAccountId: string | null,
      status: AccountRosterRowOutcome['status'],
      reason?: AccountRosterRowOutcome['reason']
    ) =>
      outcomes.push({
        provider: 'devin',
        index,
        targetAccountId,
        status,
        needsSignIn: false,
        ...(reason ? { reason } : {})
      })

    const providerDir = join(root, 'devin')
    mkdirSync(providerDir, { recursive: true, mode: 0o700 })
    assertOwned(providerDir)

    for (let index = 0; index < section.accounts.length; index += 1) {
      const row = section.accounts[index]
      const id = row.id.trim().toLowerCase()
      if (!UUID_RE.test(id)) {
        push(index, null, 'skipped', 'missingIdentity')
        continue
      }
      if (seen.has(id)) {
        push(index, seen.get(id) ?? null, 'skipped', 'duplicateInSource')
        continue
      }
      if (accounts.some((a) => a.id.toLowerCase() === id)) {
        seen.set(id, id)
        push(index, id, 'kept')
        continue
      }
      if (accounts.some((a) => a.label.trim().toLowerCase() === row.label.trim().toLowerCase())) {
        seen.set(id, null)
        push(index, null, 'skipped', 'ambiguousLabel')
        continue
      }
      if (accounts.length >= 64) {
        seen.set(id, null)
        push(index, null, 'skipped', 'capacityReached')
        continue
      }
      const dir = join(providerDir, id)
      let created = false
      let owned = false
      try {
        mkdirSync(dir, { mode: 0o700 })
        created = true
        assertOwned(dir)
        owned = true
        const toml = `${stringify({ windsurf_api_key: row.windsurfApiKey.trim() }).trimEnd()}\n`
        if (
          !writeSecureFile(join(dir, 'data', 'devin', 'credentials.toml'), toml, {
            ownerOnly: true,
            durable: true
          })
        ) {
          throw new Error('Could not restrict Devin credential permissions.')
        }
        if (row.paused) {
          deps.applyPause?.(id)
        }
        accounts.push({ id, label: row.label.trim(), integrations: ['devin'], createdAt: now() })
        createdDirs.push({ id, dir })
        seen.set(id, id)
        push(index, id, 'added')
      } catch (error) {
        if (!created && (error as NodeJS.ErrnoException)?.code === 'EEXIST') {
          seen.set(id, null)
          push(index, null, 'skipped', 'unownedPath')
          continue
        }
        if (created && owned && isProvenUnregistered(deps.service, id)) {
          rmSync(dir, { recursive: true, force: true })
        }
        seen.set(id, null)
        push(index, null, 'failed', 'providerFailed')
      }
    }

    let nextActive = state.activeAccountId
    if (wasEmpty && nextActive === null && typeof section.selectedIndex === 'number') {
      const picked = outcomes[section.selectedIndex]?.targetAccountId
      if (picked && accounts.some((a) => a.id === picked)) {
        nextActive = picked
      }
    }
    if (createdDirs.length > 0) {
      try {
        persist('devin', { accounts, activeAccountId: nextActive })
      } catch {
        for (const item of createdDirs) {
          if (isProvenUnregistered(deps.service, item.id)) {
            rmSync(item.dir, { recursive: true, force: true })
          }
        }
        outcomes.length = 0
        for (let i = 0; i < section.accounts.length; i += 1) {
          push(i, null, 'failed', 'providerFailed')
        }
        return { outcomes, selectionRevision: 0, selectedTargetAccountId: null }
      }
    }
    return {
      outcomes,
      selectionRevision: 0,
      selectedTargetAccountId: wasEmpty ? nextActive : null
    }
  })
}

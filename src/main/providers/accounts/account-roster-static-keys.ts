import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { parse } from 'smol-toml'
import type {
  AccountRosterProviderResult,
  AccountRosterRowOutcome,
  DevinRosterImportRow,
  UsageKeyImportOutcome,
  UsageKeysImportParams
} from '../../../shared/rpc-contract/accounts/account-roster-import-params'
import { writeSecureFile } from '../../../shared/secure-storage/secure-file'
import type { ManagedDataAccountService } from '../../managed-data-accounts/service'

const MAX_TOML_BYTES = 16 * 1024 * 1024

function readActiveDevinKey(filePath: string): string | null {
  const stat = lstatSync(filePath)
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_TOML_BYTES) {
    throw new Error('Unsafe Devin credential file.')
  }
  const parsed = parse(readFileSync(filePath, 'utf8')) as Record<string, unknown>
  const key = typeof parsed.windsurf_api_key === 'string' ? parsed.windsurf_api_key.trim() : ''
  return key.length > 0 ? key : null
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
  if (deps.sections.minimax && deps.readMiniMaxApiKey) {
    const key = (await deps.readMiniMaxApiKey())?.trim()
    if (key) {
      usageKeys.minimaxApiKey = key
    }
  }
  if (deps.sections.zcodePlan && deps.readZcodePlanApiKey) {
    const key = (await deps.readZcodePlanApiKey())?.trim()
    if (key) {
      usageKeys.zcodePlanApiKey = key
    }
  }
  let devin: { accounts: DevinRosterImportRow[]; selectedIndex: number | null } | undefined
  if (deps.sections.devin && deps.devinService) {
    const devinService = deps.devinService
    devin = await devinService.runRosterOp(async ({ root, assertOwned }) => {
      const state = devinService.list('devin')
      const active = state.activeAccountId
        ? state.accounts.find((a) => a.id === state.activeAccountId && !a.signedOutAt)
        : undefined
      if (!active) {
        return undefined
      }
      const dir = join(root, 'devin', active.id.toLowerCase())
      assertOwned(dir)
      const filePath = join(dir, 'data', 'devin', 'credentials.toml')
      const key = existsSync(filePath) ? readActiveDevinKey(filePath) : null
      if (!key) {
        return undefined
      }
      return {
        accounts: [
          {
            id: active.id.toLowerCase(),
            label: active.label,
            paused: deps.pausedDevinIds?.has(active.id) ?? false,
            windsurfApiKey: key
          }
        ],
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
  runLocked: <T>(op: () => Promise<T>) => Promise<T>
  isOccupied: () => Promise<boolean>
  saveKey: (apiKey: string) => Promise<void>
  getProtection: () => Promise<string | null>
  invalidateCache: () => void
}

async function importOneUsageKey(
  apiKey: string | null | undefined,
  hasUsagePoller: boolean,
  slot: StaticUsageKeySlot | undefined
): Promise<UsageKeyImportOutcome | undefined> {
  if (!apiKey) {
    return undefined
  }
  if (!hasUsagePoller || !slot) {
    return { status: 'skipped', reason: 'noUsagePoller' }
  }
  try {
    return await slot.runLocked(async () => {
      if (await slot.isOccupied()) {
        return { status: 'kept', protection: await slot.getProtection(), reason: 'occupied' }
      }
      await slot.saveKey(apiKey)
      slot.invalidateCache()
      return { status: 'added', protection: await slot.getProtection() }
    })
  } catch {
    return { status: 'failed', reason: 'providerFailed' }
  }
}

/** Create-only serialized import of MiniMax and Z.AI API keys without triggering usage refreshes. */
export async function importUsageKeysV1(
  usageKeys: UsageKeysImportParams,
  deps: { hasUsagePoller: boolean; minimax?: StaticUsageKeySlot; zcodePlan?: StaticUsageKeySlot }
): Promise<{ minimax?: UsageKeyImportOutcome; zcodePlan?: UsageKeyImportOutcome }> {
  const minimax = await importOneUsageKey(
    usageKeys.minimaxApiKey,
    deps.hasUsagePoller,
    deps.minimax
  )
  const zcodePlan = await importOneUsageKey(
    usageKeys.zcodePlanApiKey,
    deps.hasUsagePoller,
    deps.zcodePlan
  )
  return { ...(minimax ? { minimax } : {}), ...(zcodePlan ? { zcodePlan } : {}) }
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
    const seen = new Set<string>()
    const outcomes: AccountRosterRowOutcome[] = []
    let changed = false

    for (let index = 0; index < section.accounts.length; index += 1) {
      const row = section.accounts[index]
      const id = row.id.trim().toLowerCase()
      if (seen.has(id)) {
        outcomes.push({
          provider: 'devin',
          index,
          targetAccountId: id,
          status: 'skipped',
          needsSignIn: false,
          reason: 'duplicateInSource'
        })
        continue
      }
      seen.add(id)
      if (accounts.some((a) => a.id.toLowerCase() === id)) {
        outcomes.push({
          provider: 'devin',
          index,
          targetAccountId: id,
          status: 'kept',
          needsSignIn: false
        })
        continue
      }
      if (accounts.some((a) => a.label.trim().toLowerCase() === row.label.trim().toLowerCase())) {
        outcomes.push({
          provider: 'devin',
          index,
          targetAccountId: null,
          status: 'skipped',
          needsSignIn: false,
          reason: 'ambiguousLabel'
        })
        continue
      }
      if (accounts.length >= 64) {
        outcomes.push({
          provider: 'devin',
          index,
          targetAccountId: null,
          status: 'skipped',
          needsSignIn: false,
          reason: 'capacityReached'
        })
        continue
      }
      const dir = join(root, 'devin', id)
      if (existsSync(dir)) {
        outcomes.push({
          provider: 'devin',
          index,
          targetAccountId: null,
          status: 'skipped',
          needsSignIn: false,
          reason: 'unownedPath'
        })
        continue
      }
      try {
        mkdirSync(dir, { recursive: true, mode: 0o700 })
        assertOwned(dir)
        const toml = `windsurf_api_key = ${JSON.stringify(row.windsurfApiKey.trim())}\n`
        if (!writeSecureFile(join(dir, 'data', 'devin', 'credentials.toml'), toml)) {
          throw new Error('Could not restrict Devin credential permissions.')
        }
        if (row.paused) {
          deps.applyPause?.(id)
        }
        accounts.push({ id, label: row.label.trim(), integrations: ['devin'], createdAt: now() })
        changed = true
        outcomes.push({
          provider: 'devin',
          index,
          targetAccountId: id,
          status: 'added',
          needsSignIn: false
        })
      } catch {
        if (!deps.service.list('devin').accounts.some((a) => a.id.toLowerCase() === id)) {
          rmSync(dir, { recursive: true, force: true })
        }
        outcomes.push({
          provider: 'devin',
          index,
          targetAccountId: null,
          status: 'failed',
          needsSignIn: false,
          reason: 'providerFailed'
        })
      }
    }

    let nextActive = state.activeAccountId
    if (wasEmpty && nextActive === null && typeof section.selectedIndex === 'number') {
      const picked = outcomes[section.selectedIndex]?.targetAccountId
      if (picked) {
        nextActive = picked
      }
    }
    if (changed) {
      persist('devin', { accounts, activeAccountId: nextActive })
    }
    return {
      outcomes,
      selectionRevision: 0,
      selectedTargetAccountId: wasEmpty ? nextActive : null
    }
  })
}

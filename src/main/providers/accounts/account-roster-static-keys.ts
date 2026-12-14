import { lstatSync, mkdirSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { join, sep } from 'node:path'
import { parse, stringify } from 'smol-toml'
import type {
  AccountRosterProviderResult,
  AccountRosterRowOutcome,
  DevinRosterImportRow,
  UsageKeysImportParams
} from '../../../shared/rpc-contract/accounts/account-roster-import-params'
import { writeSecureFile } from '../../../shared/secure-storage/secure-file'
import { isPendingManagedDataAccount } from '../../managed-data-accounts/managed-data-account-state'
import type { ManagedDataAccountService } from '../../managed-data-accounts/service'
import { readMiniMaxApiKey } from '../../minimax/minimax-api-key-store'
import { readZcodePlanApiKey } from '../../zcode/zcode-plan-api-key-store'
import {
  assertNoSymlinkDir,
  isProvenUnregisteredDataAccount
} from './account-roster-opencode-projection'

export {
  createHostUsageKeySlots,
  importUsageKeysV1,
  type StaticUsageKeySlot
} from './account-roster-usage-keys'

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
      if (state.accounts.length === 0) {
        return undefined
      }
      const activeId = state.activeAccountId?.toLowerCase() ?? null
      const rows: DevinRosterImportRow[] = []
      let selectedIndex: number | null = null
      for (const account of state.accounts) {
        const id = account.id.toLowerCase()
        const isActive = activeId === id
        let key: string | null = null
        if (isActive && !account.signedOutAt && !isPendingManagedDataAccount(account)) {
          const dir = join(root, 'devin', id)
          if (orNullOnEnoent(() => (assertOwned(dir), true))) {
            key = readActiveDevinKey(dir)
          }
        }
        if (isActive) {
          selectedIndex = rows.length
        }
        const paused = Array.from(deps.pausedDevinIds ?? []).some((p) => p.toLowerCase() === id)
        rows.push({ id, label: account.label, paused, ...(key ? { windsurfApiKey: key } : {}) })
      }
      return { accounts: rows, selectedIndex }
    })
  }
  return {
    ...(Object.keys(usageKeys).length > 0 ? { usageKeys } : {}),
    ...(devin ? { devin } : {})
  }
}

const isDevUnreg = (s: Pick<ManagedDataAccountService, 'list'>, id: string) =>
  isProvenUnregisteredDataAccount(s, 'devin', id)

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
    const filledPendingDirs: string[] = []
    const outcomes: AccountRosterRowOutcome[] = []
    const push = (
      index: number,
      targetAccountId: string | null,
      status: AccountRosterRowOutcome['status'],
      reason?: AccountRosterRowOutcome['reason'],
      needsSignIn = false
    ) =>
      outcomes.push({
        provider: 'devin',
        index,
        targetAccountId,
        status,
        needsSignIn,
        ...(reason ? { reason } : {})
      })

    const providerDir = join(root, 'devin')
    mkdirSync(providerDir, { recursive: true, mode: 0o700 })
    assertOwned(providerDir)
    let changed = false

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
      const existingIdx = accounts.findIndex((a) => a.id.toLowerCase() === id)
      const fillingPending =
        existingIdx !== -1 && isPendingManagedDataAccount(accounts[existingIdx])
      const key = row.windsurfApiKey?.trim() || null
      if (existingIdx !== -1 && !fillingPending) {
        seen.set(id, id)
        push(index, id, 'kept')
        continue
      }
      if (fillingPending && !key) {
        seen.set(id, id)
        push(index, id, 'kept', undefined, true)
        continue
      }
      if (
        !fillingPending &&
        accounts.some((a) => a.label.trim().toLowerCase() === row.label.trim().toLowerCase())
      ) {
        seen.set(id, null)
        push(index, null, 'skipped', 'ambiguousLabel')
        continue
      }
      if (!fillingPending && accounts.length >= 64) {
        seen.set(id, null)
        push(index, null, 'skipped', 'capacityReached')
        continue
      }
      const dir = join(providerDir, id)
      let created = false
      let owned = false
      try {
        if (!fillingPending) {
          mkdirSync(dir, { mode: 0o700 })
          created = true
        }
        assertOwned(dir)
        owned = true
        if (key) {
          assertNoSymlinkDir(dir, 'data')
          assertNoSymlinkDir(dir, join('data', 'devin'))
          const toml = `${stringify({ windsurf_api_key: key }).trimEnd()}\n`
          if (
            !writeSecureFile(join(dir, 'data', 'devin', 'credentials.toml'), toml, {
              ownerOnly: true,
              durable: true
            })
          ) {
            throw new Error('Could not restrict Devin credential permissions.')
          }
        }
        if (row.paused && !fillingPending) {
          deps.applyPause?.(id)
        }
        const ts = now()
        if (fillingPending) {
          const { signedOutAt: _drop, ...rest } = accounts[existingIdx]
          accounts[existingIdx] = { ...rest, integrations: ['devin'] }
          filledPendingDirs.push(dir)
        } else {
          accounts.push({
            id,
            label: row.label.trim(),
            integrations: key ? ['devin'] : [],
            createdAt: ts,
            ...(key ? {} : { signedOutAt: ts })
          })
          createdDirs.push({ id, dir })
        }
        changed = true
        seen.set(id, id)
        push(index, id, 'added', undefined, !key)
      } catch (error) {
        if (!created && !fillingPending && (error as NodeJS.ErrnoException)?.code === 'EEXIST') {
          seen.set(id, null)
          push(index, null, 'skipped', 'unownedPath')
          continue
        }
        if (created && owned && isDevUnreg(deps.service, id)) {
          rmSync(dir, { recursive: true, force: true })
        } else if (fillingPending && owned) {
          rmSync(join(dir, 'data'), { recursive: true, force: true })
        }
        seen.set(id, null)
        push(index, null, 'failed', 'providerFailed')
      }
    }

    let nextActive = state.activeAccountId
    if (wasEmpty && nextActive === null && typeof section.selectedIndex === 'number') {
      const out = outcomes[section.selectedIndex]
      if (
        out?.targetAccountId &&
        !out.needsSignIn &&
        accounts.some((a) => a.id === out.targetAccountId)
      ) {
        nextActive = out.targetAccountId
      }
    }
    if (changed) {
      try {
        persist('devin', { accounts, activeAccountId: nextActive })
      } catch {
        for (const item of createdDirs) {
          if (isDevUnreg(deps.service, item.id)) {
            rmSync(item.dir, { recursive: true, force: true })
          }
        }
        for (const dir of filledPendingDirs) {
          rmSync(join(dir, 'data'), { recursive: true, force: true })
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

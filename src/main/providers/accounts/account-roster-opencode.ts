import { spawn } from 'node:child_process'
import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import {
  ACCOUNT_ROSTER_MAX_ROWS,
  type AccountRosterProviderResult,
  type AccountRosterRowOutcome,
  type OpenCodeRosterImportRow
} from '../../../shared/rpc-contract/accounts/account-roster-import-params'
import { isPendingManagedDataAccount } from '../../managed-data-accounts/managed-data-account-state'
import type { ManagedDataAccountService } from '../../managed-data-accounts/service'
import SyncDatabase from '../../sqlite/sync-database'
import {
  assertCleanOpenCodeDb,
  assertNoSymlinkDir,
  assertOwnedRegularOpenCodeDb,
  hardenAndVerifyOpenCodeDb,
  isProvenUnregisteredDataAccount
} from './account-roster-opencode-projection'

export {
  captureIntoPendingDataProfile,
  projectOpenCodeFilteredKeysV1
} from './account-roster-opencode-projection'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const IMPORTER_TIMEOUT_MS = 30_000

export type OpenCodeOfflineImporter = (args: {
  dataHome: string
  stateHome: string
  configHome: string
  stdinJson: string
  env: Record<string, string>
}) => Promise<{ ok: true } | { ok: false; unavailable?: boolean }>

export const defaultOpenCodeOfflineImporter: OpenCodeOfflineImporter = async ({
  configHome,
  stdinJson,
  env
}) =>
  new Promise((resolve) => {
    let settled = false
    const done = (res: { ok: true } | { ok: false; unavailable?: boolean }) => {
      if (!settled) {
        settled = true
        clearTimeout(timer)
        resolve(res)
      }
    }
    const child = spawn('opencode', ['auth', 'import'], {
      cwd: configHome,
      env,
      windowsHide: true,
      stdio: ['pipe', 'ignore', 'ignore']
    })
    const timer = setTimeout(() => {
      child.kill()
      done({ ok: false })
    }, IMPORTER_TIMEOUT_MS)
    child.stdin.on('error', () => {})
    child.on('error', (err: NodeJS.ErrnoException) =>
      done({ ok: false, unavailable: err.code === 'ENOENT' })
    )
    child.on('close', (code) => done(code === 0 ? { ok: true } : { ok: false }))
    child.stdin.end(stdinJson)
  })

function cleanSubdirs(dir: string): void {
  for (const sub of ['data', 'state', 'config', 'cache']) {
    rmSync(join(dir, sub), { recursive: true, force: true })
  }
}

/** Create-only / pending-fill serialized import of OpenCode profiles via offline stdin importer. */
export async function importOpenCodeProfilesV1(
  section: { accounts: readonly OpenCodeRosterImportRow[]; selectedIndex?: number | null },
  deps: {
    service: Pick<ManagedDataAccountService, 'list' | 'runRosterOp'>
    runImporter?: OpenCodeOfflineImporter
    applyPause?: (accountId: string) => void
    now?: () => number
  }
): Promise<AccountRosterProviderResult> {
  const now = deps.now ?? Date.now
  const runImporter = deps.runImporter ?? defaultOpenCodeOfflineImporter
  return deps.service.runRosterOp(async ({ root, assertOwned, persist }) => {
    const state = deps.service.list('opencode')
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
      needsSignIn = false,
      reason?: AccountRosterRowOutcome['reason'],
      missingIntegrations?: string[]
    ) =>
      outcomes.push({
        provider: 'opencode',
        index,
        targetAccountId,
        status,
        needsSignIn,
        ...(missingIntegrations?.length ? { missingIntegrations } : {}),
        ...(reason ? { reason } : {})
      })
    let changed = false
    const providerDir = join(root, 'opencode')
    try {
      mkdirSync(providerDir, { mode: 0o700 })
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'EEXIST') {
        throw error
      }
    }
    assertOwned(providerDir)

    for (let index = 0; index < section.accounts.length; index += 1) {
      const row = section.accounts[index]
      const id = row.id.trim().toLowerCase()
      if (!UUID_RE.test(id)) {
        push(index, null, 'skipped', false, 'missingIdentity')
        continue
      }
      if (seen.has(id)) {
        push(index, seen.get(id) ?? null, 'skipped', false, 'duplicateInSource')
        continue
      }
      const existingIdx = accounts.findIndex((a) => a.id.toLowerCase() === id)
      const fillingPending =
        existingIdx !== -1 && isPendingManagedDataAccount(accounts[existingIdx])
      if (existingIdx !== -1 && !fillingPending) {
        seen.set(id, id)
        push(index, id, 'kept')
        continue
      }
      if (
        !fillingPending &&
        accounts.some((a) => a.label.trim().toLowerCase() === row.label.trim().toLowerCase())
      ) {
        seen.set(id, null)
        push(index, null, 'skipped', false, 'ambiguousLabel')
        continue
      }
      if (!fillingPending && accounts.length >= 64) {
        seen.set(id, null)
        push(index, null, 'skipped', false, 'capacityReached')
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
        for (const sub of ['data', 'state', 'config', 'cache']) {
          assertNoSymlinkDir(dir, sub)
        }
        const dataHome = join(dir, 'data')
        const stateHome = join(dir, 'state')
        const configHome = join(dir, 'config')
        let installed: string[] = []
        let failReason: 'importerUnavailable' | 'providerFailed' | undefined
        if (row.keys.length > 0) {
          mkdirSync(dataHome, { recursive: true, mode: 0o700 })
          mkdirSync(stateHome, { recursive: true, mode: 0o700 })
          mkdirSync(configHome, { recursive: true, mode: 0o700 })
          const stdinJson = JSON.stringify(
            row.keys.map((k) => ({ integration_id: k.integrationId, type: 'key', key: k.key }))
          )
          const env = {
            PATH: process.env.PATH ?? '',
            HOME: dir,
            USERPROFILE: dir,
            XDG_DATA_HOME: dataHome,
            XDG_STATE_HOME: stateHome,
            XDG_CONFIG_HOME: configHome,
            XDG_CACHE_HOME: join(dir, 'cache'),
            OPENCODE_DB: 'opencode.db',
            OPENCODE_AUTH_CONTENT: ''
          }
          const res = await runImporter({ dataHome, stateHome, configHome, stdinJson, env })
          if (res.ok) {
            const dbPath = assertOwnedRegularOpenCodeDb(dir)
            if (dbPath) {
              hardenAndVerifyOpenCodeDb(dbPath)
              const db = new SyncDatabase(dbPath, {
                readonly: true,
                fileMustExist: true,
                timeout: 1500
              })
              try {
                assertCleanOpenCodeDb(db)
                installed = (
                  db.prepare('SELECT DISTINCT integration_id FROM credential LIMIT 65').all() as {
                    integration_id: string
                  }[]
                ).map((r) => r.integration_id)
              } finally {
                db.close()
              }
            }
            if (installed.length === 0) {
              cleanSubdirs(dir)
            }
          } else {
            cleanSubdirs(dir)
            failReason = res.unavailable ? 'importerUnavailable' : 'providerFailed'
          }
        }
        if (row.paused && !fillingPending) {
          deps.applyPause?.(id)
        }
        const ts = now()
        const isPending = installed.length === 0
        if (fillingPending) {
          if (!isPending) {
            const { signedOutAt: _drop, ...rest } = accounts[existingIdx]
            accounts[existingIdx] = { ...rest, integrations: installed }
            filledPendingDirs.push(dir)
            changed = true
          }
        } else {
          accounts.push({
            id,
            label: row.label.trim(),
            integrations: installed,
            createdAt: ts,
            ...(isPending ? { signedOutAt: ts } : {})
          })
          createdDirs.push({ id, dir })
          changed = true
        }
        seen.set(id, id)
        const installedSet = new Set(installed)
        const missing = Array.from(
          new Set([
            ...(row.missingIntegrations ?? []),
            ...row.keys.map((k) => k.integrationId).filter((intId) => !installedSet.has(intId))
          ])
        ).slice(0, ACCOUNT_ROSTER_MAX_ROWS)
        push(
          index,
          id,
          fillingPending && isPending ? 'kept' : 'added',
          isPending,
          failReason,
          missing
        )
      } catch (error) {
        if (!created && !fillingPending && (error as NodeJS.ErrnoException)?.code === 'EEXIST') {
          seen.set(id, null)
          push(index, null, 'skipped', false, 'unownedPath')
          continue
        }
        if (created && owned && isProvenUnregisteredDataAccount(deps.service, 'opencode', id)) {
          rmSync(dir, { recursive: true, force: true })
        } else if (fillingPending && owned) {
          cleanSubdirs(dir)
        }
        seen.set(id, null)
        push(index, null, 'failed', false, 'providerFailed')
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
        persist('opencode', { accounts, activeAccountId: nextActive })
      } catch {
        for (const item of createdDirs) {
          if (isProvenUnregisteredDataAccount(deps.service, 'opencode', item.id)) {
            rmSync(item.dir, { recursive: true, force: true })
          }
        }
        for (const dir of filledPendingDirs) {
          cleanSubdirs(dir)
        }
        throw new Error('Could not persist OpenCode accounts.')
      }
    }
    return { outcomes, selectionRevision: 0, selectedTargetAccountId: wasEmpty ? nextActive : null }
  })
}

import type * as FsPromises from 'node:fs/promises'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type {
  ProviderRateLimits,
  RateLimitRuntimeTarget
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  _resetSecretStoreForTests,
  setSecretStore
} from '../../../../shared/secure-storage/secret-store'
import { AgyAccountSelection } from '../../../antigravity/agy-account-selection'
import * as accountHost from '../../../antigravity/native-account-host'
import { AntigravityAccountService } from '../../../antigravity/native-account-service'
import { createEncryptedAntigravityAccountStore } from '../../../antigravity/native-account-store'
import { credential, harness } from '../../../antigravity/native-account-test-fixtures'
import { createAntigravityAccountUsageRecorder } from './antigravity-account-usage'

const denied = vi.hoisted(() => ({ path: '' }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof FsPromises>()
  return {
    ...fs,
    stat: (...args: Parameters<typeof fs.stat>) =>
      args[0] === denied.path
        ? Promise.reject(Object.assign(new Error('denied'), { code: 'EACCES' }))
        : fs.stat(...args)
  }
})
vi.mock('./antigravity-inactive-account-usage', () => ({
  sweepStaleInactiveAntigravityHomes: async () => {}
}))

const HOST: RateLimitRuntimeTarget = { runtime: 'host', wslDistro: null }
let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orca-agy-completion-'))
  setSecretStore({
    isEncryptionAvailable: () => true,
    describeProtectionGap: () => null,
    describeSealing: () => ({ kind: 'os-keychain' }),
    encryptString: (value) => Buffer.from(`sealed:${Buffer.from(value).toString('base64')}`),
    decryptString: (value) => Buffer.from(value.toString().slice(7), 'base64').toString()
  })
})
afterEach(() => {
  denied.path = ''
  vi.restoreAllMocks()
  rmSync(dir, { recursive: true, force: true })
  _resetSecretStoreForTests()
})

it('fails closed at completion without clearing the saved selection when the vault is unreadable', async () => {
  const path = join(dir, 'vault')
  const real = createEncryptedAntigravityAccountStore(path)
  const selection = new AgyAccountSelection()
  const service = new AntigravityAccountService(
    {
      read: async () => {
        const vault = await real.read()
        selection.note(vault)
        return vault
      },
      write: async (vault) => {
        await real.write(vault)
        selection.note(vault)
      }
    },
    harness(credential('alpha')).backend,
    undefined,
    undefined,
    undefined,
    () => true
  )
  vi.spyOn(accountHost, 'getAntigravityAccountVaultPath').mockReturnValue(path)
  vi.spyOn(accountHost, 'getAntigravityAccountService').mockResolvedValue(service)
  const [saved] = (await service.addCurrentAccount()).accounts
  await real.write({ ...(await real.read()), selectedAccountId: saved.id })
  await service.readSelection()
  expect(selection.target()).toBe(saved.id)
  const recorder = createAntigravityAccountUsageRecorder()
  const { login } = await recorder.readSnapshot(HOST)
  expect(login).toBeTruthy()
  denied.path = path
  const quota: ProviderRateLimits = {
    provider: 'antigravity',
    session: null,
    weekly: { usedPercent: 42, windowMinutes: 10_080, resetsAt: null, resetDescription: null },
    updatedAt: Date.parse('2026-12-01T12:00:00Z'),
    error: null,
    status: 'ok'
  }
  expect(await recorder.finish(HOST, login!, quota)).toEqual({
    switched: true,
    account: null,
    accounts: null
  })
  expect(await recorder.finish(HOST, login!, { ...quota, status: 'unavailable' })).toBeNull()
  expect(selection.target()).toBe(saved.id)
})

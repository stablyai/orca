import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  closeTestStores,
  createStore,
  readPersistedState,
  testState
} from '../persistence/persistence-test-harness'
import { createEmptyRateLimitState } from '../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import { ZcodeResetCreditCoordinator } from './zcode-reset-credit-coordinator'
import { zcodeResetCreditScope } from './zcode-reset-credit-scope'
import {
  fetchZcodeResetCredits,
  readZcodeResetAccountId,
  redeemZcodeResetCredit
} from './zcode-reset-credits'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: { isEncryptionAvailable: () => false }
}))

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-zcode-reset-restart-'))
})

afterEach(async () => {
  vi.unstubAllGlobals()
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
})

it('reuses the durably saved redemption after a lost reply and reopening the profile', async () => {
  let accountId = 'account-a'
  let acceptedKey: string | undefined
  let spent = 0
  let requests = 0
  const rateLimits = {
    consumeZcodeResetCredit: async (
      resetType: string,
      key?: string,
      expectedAccountId?: string
    ) => {
      requests++
      expect(resetType).toBe('FIVE_HOUR')
      expect(expectedAccountId).toBe('account-a')
      expect(key).toMatch(/^[0-9a-f-]{36}$/)
      expect(readPersistedState().zcodeResetCreditAttempts).toEqual({
        version: 2,
        pending: [
          {
            resetType: 'FIVE_HOUR',
            idempotencyKey: key,
            accountId: 'account-a',
            startedAt: expect.any(Number)
          }
        ]
      })
      if (acceptedKey === undefined) {
        acceptedKey = key
        spent++
        throw new Error('reply lost after server acceptance')
      }
      expect(key).toBe(acceptedKey)
      return createEmptyRateLimitState()
    }
  }
  const first = new ZcodeResetCreditCoordinator({
    store: createStore(),
    rateLimits,
    readAccountId: () => accountId
  })
  await expect(first.consumeCurrent('FIVE_HOUR', zcodeResetCreditScope(accountId))).rejects.toThrow(
    'reply lost'
  )
  await closeTestStores()

  const recovered = new ZcodeResetCreditCoordinator({
    store: createStore(),
    rateLimits,
    readAccountId: () => accountId
  })
  accountId = 'account-b'
  await expect(
    recovered.consumeCurrent('FIVE_HOUR', zcodeResetCreditScope(accountId))
  ).rejects.toThrow('another CLI account')
  expect(requests).toBe(1)
  accountId = 'account-a'
  await recovered.consumeCurrent('FIVE_HOUR', zcodeResetCreditScope(accountId))
  expect(requests).toBe(2)
  expect(spent).toBe(1)
  await closeTestStores()

  expect(createStore().getZcodeResetCreditAttempts()).toEqual({ version: 2, pending: [] })
})

it('refuses a confirmation shown for another account before persisting or spending', async () => {
  const store = createStore()
  let requests = 0
  const coordinator = new ZcodeResetCreditCoordinator({
    store,
    readAccountId: () => 'account-b',
    rateLimits: {
      consumeZcodeResetCredit: async () => {
        requests++
        return createEmptyRateLimitState()
      }
    }
  })
  await expect(
    coordinator.consumeCurrent('FIVE_HOUR', zcodeResetCreditScope('account-a'))
  ).rejects.toThrow('confirmation is stale')
  await expect(coordinator.consumeCurrent('WEEK', '')).rejects.toThrow('confirmation is stale')
  expect(requests).toBe(0)
  expect(store.getZcodeResetCreditAttempts()).toEqual({ version: 2, pending: [] })
  await coordinator.consumeCurrent('FIVE_HOUR', zcodeResetCreditScope('account-b'))
  expect(requests).toBe(1)
})

it('refuses a successful confirmation replay when the client loses the host reply', async () => {
  const path = join(testState.dir, 'synthetic-credentials.json')
  writeFileSync(
    path,
    JSON.stringify({
      zcodejwttoken: 'synthetic-jwt',
      'oauth:bigmodel:access_token': 'synthetic-plan-token',
      'oauth:bigmodel:user_info': JSON.stringify({ id: 'synthetic-account' }),
      'oauth:active_provider': 'bigmodel'
    })
  )
  const host = { home: testState.dir, platform: 'linux' as const, username: 'synthetic', env: {} }
  let requests = 0
  vi.stubGlobal('fetch', async (input: string | URL | Request) => {
    if (String(input).endsWith('/status')) {
      return Response.json({
        code: 200,
        data: { available_five_hour_resets: [], available_week_resets: [] }
      })
    }
    requests++
    return Response.json({ code: 200, data: { used: true } })
  })
  await fetchZcodeResetCredits({ credentialStorePath: path, host })
  const accountId = await readZcodeResetAccountId(path, host)
  if (!accountId) {
    throw new Error('Synthetic account did not decode')
  }
  const store = createStore()
  const coordinator = new ZcodeResetCreditCoordinator({
    store,
    readAccountId: () => accountId,
    rateLimits: {
      consumeZcodeResetCredit: async (resetType, key, expectedAccountId) => {
        if (!key) {
          throw new Error('Missing persisted key')
        }
        await redeemZcodeResetCredit({
          credentialStorePath: path,
          credentialHost: host,
          resetType,
          idempotencyKey: key,
          accountId: expectedAccountId
        })
        return createEmptyRateLimitState()
      }
    }
  })
  const confirmation = zcodeResetCreditScope(accountId)
  await coordinator.consumeCurrent('FIVE_HOUR', confirmation)
  expect(store.getZcodeResetCreditAttempts()).toEqual({ version: 2, pending: [] })
  await expect(coordinator.consumeCurrent('FIVE_HOUR', confirmation)).rejects.toThrow(
    'confirmation is stale'
  )
  expect(requests).toBe(1)
  expect(zcodeResetCreditScope(accountId)).not.toBe(confirmation)
})

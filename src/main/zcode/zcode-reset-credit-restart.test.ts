import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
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

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: { isEncryptionAvailable: () => false }
}))

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-zcode-reset-restart-'))
})

afterEach(async () => {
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

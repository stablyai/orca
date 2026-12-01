import { expect, it } from 'vitest'
import type { ZcodeResetCreditAttempts } from '../../shared/zcode-reset-credit-attempts'
import { createEmptyRateLimitState } from '../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import { ZcodeResetCreditCoordinator } from './zcode-reset-credit-coordinator'
import {
  retireZcodeResetCreditConfirmations,
  zcodeResetCreditScope
} from './zcode-reset-credit-scope'

it('refuses queued confirmation after another reset retires its scope', async () => {
  let attempts: ZcodeResetCreditAttempts = { version: 2, pending: [] }
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const queued = Promise.withResolvers<void>()
  let queueRequested = false
  const spent: string[] = []
  const coordinator = new ZcodeResetCreditCoordinator({
    readAccountId: () => {
      if (queueRequested) {
        queued.resolve()
      }
      return 'synthetic-account'
    },
    store: {
      getZcodeResetCreditAttempts: () => structuredClone(attempts),
      replaceZcodeResetCreditAttemptsAndFlush: async (next) => {
        attempts = structuredClone(next)
      }
    },
    rateLimits: {
      consumeZcodeResetCredit: async (type) => {
        spent.push(type)
        entered.resolve()
        await release.promise
        retireZcodeResetCreditConfirmations()
        return createEmptyRateLimitState()
      }
    }
  })
  const scope = zcodeResetCreditScope('synthetic-account')
  const first = coordinator.consumeCurrent('FIVE_HOUR', scope)
  await entered.promise
  queueRequested = true
  const second = expect(coordinator.consumeCurrent('WEEK', scope)).rejects.toThrow('stale')
  await queued.promise
  release.resolve()
  await Promise.all([first, second])
  expect(spent).toEqual(['FIVE_HOUR'])
  expect(attempts).toEqual({ version: 2, pending: [] })
})

it('projects only the current account recovery types and keeps the key across restart', async () => {
  let attempts: ZcodeResetCreditAttempts = { version: 2, pending: [] }
  let account = 'account-a'
  let replyLost = true
  const keys: string[] = []
  const dependencies = {
    readAccountId: () => account,
    store: {
      getZcodeResetCreditAttempts: () => structuredClone(attempts),
      replaceZcodeResetCreditAttemptsAndFlush: async (next: ZcodeResetCreditAttempts) => {
        attempts = structuredClone(next)
      }
    },
    rateLimits: {
      consumeZcodeResetCredit: async (_type: 'FIVE_HOUR' | 'WEEK', key?: string) => {
        keys.push(key ?? '')
        if (replyLost) {
          throw new Error('Synthetic lost reply')
        }
        return createEmptyRateLimitState()
      }
    }
  }
  const first = new ZcodeResetCreditCoordinator(dependencies)
  await expect(first.consumeCurrent('FIVE_HOUR', zcodeResetCreditScope(account))).rejects.toThrow(
    'lost reply'
  )
  const restarted = new ZcodeResetCreditCoordinator(dependencies)
  expect(await restarted.getRecovery()).toEqual({
    confirmationScope: zcodeResetCreditScope(account),
    pendingTypes: ['FIVE_HOUR']
  })
  account = 'account-b'
  expect(await restarted.getRecovery()).toBeUndefined()
  account = 'account-a'
  replyLost = false
  await restarted.consumeCurrent('FIVE_HOUR', zcodeResetCreditScope(account))
  expect(keys.length).toBe(2)
  expect(keys[0]).toBeTruthy()
  expect(keys[1]).toBe(keys[0])
  expect(await restarted.getRecovery()).toBeUndefined()
})

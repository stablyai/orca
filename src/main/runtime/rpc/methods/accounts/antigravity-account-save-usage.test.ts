import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import * as accountHost from '../../../../antigravity/accounts/native-account-host'
import { AntigravityAccountService } from '../../../../antigravity/accounts/native-account-service'
import type { AntigravityAccountVault } from '../../../../antigravity/accounts/native-account-store'
import { credential } from '../../../../antigravity/accounts/native-account-test-fixtures'
import { parseAntigravityNativeCredential } from '../../../../antigravity/credentials/native-credential-codec'
import { createAntigravityAccountUsageRecorderForService } from '../../../../rate-limits/providers/antigravity/antigravity-account-usage'
import { fetchAntigravityRateLimits } from '../../../../rate-limits/providers/antigravity/antigravity-usage-fetcher'
import { RateLimitService } from '../../../../rate-limits/service/rate-limit-service'
import { eraseRpcMethods, type RpcContext } from '../../core'
import { ANTIGRAVITY_ACCOUNT_METHODS } from './antigravity-accounts'
import * as chatBackend from './antigravity-chat-backend'

vi.mock(
  '../../../../rate-limits/providers/antigravity/antigravity-usage-fetcher',
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    fetchAntigravityRateLimits: vi.fn()
  })
)

const NOW = Date.parse('2026-12-08T12:00:00Z')
const readAgy = vi.mocked(fetchAntigravityRateLimits)

const reading = (overrides: Partial<ProviderRateLimits>): ProviderRateLimits => ({
  provider: 'antigravity',
  session: null,
  weekly: { usedPercent: 17, windowMinutes: 10_080, resetsAt: null, resetDescription: null },
  updatedAt: NOW,
  error: null,
  status: 'ok',
  usageMetadata: { authProvenance: 'host' },
  ...overrides
})

function createHarness() {
  let vault: AntigravityAccountVault = { selectedAccountId: null, accounts: [] }
  let login = credential('first')
  const readLogin = async () => parseAntigravityNativeCredential(login)
  const service = new AntigravityAccountService(
    {
      read: async () => structuredClone(vault),
      write: async (next) => {
        vault = structuredClone(next)
      }
    },
    {
      read: readLogin,
      readWithoutPrompt: async () => ({ credential: await readLogin() }),
      write: async (contents) => {
        login = contents
      }
    }
  )
  const rateLimits = new RateLimitService()
  rateLimits.setAntigravityAccountUsageRecorder(
    createAntigravityAccountUsageRecorderForService(service)
  )
  vi.spyOn(accountHost, 'getAntigravityAccountService').mockResolvedValue(service)
  // Otherwise the reply looks up, and may start, this machine's own agy.
  vi.spyOn(chatBackend, 'withAntigravityChatBackend').mockImplementation(
    async (_runtime, _target, state) => state
  )
  const runtime = {
    parts: {
      host: {
        requireStore: () => ({ getSettings: () => ({}) }),
        accounts: { usageRateLimits: () => rateLimits }
      }
    }
  }
  return {
    rateLimits,
    signInAs: (id: string) => {
      login = credential(id)
    },
    call: async (name: 'accounts.antigravityAddCurrent' | 'accounts.antigravityList') => {
      const method = eraseRpcMethods(ANTIGRAVITY_ACCOUNT_METHODS).find((m) => m.name === name)
      if (!method || 'stream' in method) {
        throw new Error(`Expected unary RPC method ${name}`)
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these handlers read only the parts stubbed above.
      await method.handler({ runtime: 'host' }, { runtime } as unknown as RpcContext)
      await vi.advanceTimersByTimeAsync(0)
    }
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  readAgy.mockReset()
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it('replaces a reading from before agy was installed when the first account is saved', async () => {
  const h = createHarness()
  readAgy.mockResolvedValueOnce(
    reading({
      weekly: null,
      status: 'unavailable',
      error: 'The Antigravity CLI (`agy`) was not found on this machine.',
      usageMetadata: { failureKind: 'cli-unavailable', authProvenance: 'host' }
    })
  )
  await h.rateLimits.refreshAntigravity({ allowDisabled: false })

  readAgy.mockResolvedValueOnce(reading({}))
  await h.call('accounts.antigravityAddCurrent')

  const { antigravity } = await h.rateLimits.getState()
  expect(antigravity).toMatchObject({ status: 'ok', error: null, weekly: { usedPercent: 17 } })
})

it('starts agy again when the signed-in account changes, not on each listing', async () => {
  const h = createHarness()
  readAgy.mockImplementation(async () => reading({}))
  await h.call('accounts.antigravityAddCurrent')
  const afterSave = readAgy.mock.calls.length
  await h.call('accounts.antigravityList')
  await h.call('accounts.antigravityList')
  await h.call('accounts.antigravityList')
  expect(readAgy).toHaveBeenCalledTimes(afterSave)

  h.signInAs('second')
  await h.call('accounts.antigravityAddCurrent')
  expect(readAgy).toHaveBeenCalledTimes(afterSave + 1)
})

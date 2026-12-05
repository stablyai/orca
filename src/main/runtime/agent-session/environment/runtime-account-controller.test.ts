import { describe, expect, it, vi } from 'vitest'
import type { RateLimitService } from '../../../rate-limits/service/rate-limit-service'
import { RuntimeAccountController, type RuntimeAccountServices } from './runtime-account-controller'

function controllerWith(rateLimits: RateLimitService): RuntimeAccountController {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double implements only the refresh methods these paths call.
  const services = {
    rateLimits,
    // The refresh paths under test never touch the account services.
    claudeAccounts: {},
    codexAccounts: {}
  } as unknown as RuntimeAccountServices
  const controller = new RuntimeAccountController()
  controller.setServices(services)
  return controller
}

function rateLimitsSpies(): {
  rateLimits: RateLimitService
  fetchInactiveClaudeAccountsOnOpen: ReturnType<typeof vi.fn>
} {
  const fetchInactiveClaudeAccountsOnOpen = vi.fn(async () => undefined)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double implements only the refresh methods these paths call.
  const rateLimits = {
    refresh: vi.fn(async () => undefined),
    refreshIfStale: vi.fn(async () => undefined),
    fetchInactiveClaudeAccountsOnOpen,
    fetchInactiveCodexAccountsOnOpen: vi.fn(async () => undefined)
  } as unknown as RateLimitService
  return { rateLimits, fetchInactiveClaudeAccountsOnOpen }
}

describe('RuntimeAccountController refresh paths', () => {
  it("asks for the inactive Claude rows with 'manual' when a person requests the snapshot", async () => {
    const { rateLimits, fetchInactiveClaudeAccountsOnOpen } = rateLimitsSpies()

    await controllerWith(rateLimits).refreshForMobile()

    expect(fetchInactiveClaudeAccountsOnOpen).toHaveBeenCalledTimes(1)
    expect(fetchInactiveClaudeAccountsOnOpen).toHaveBeenCalledWith(false, 'manual')
  })

  it('keeps the subscriber refresh automatic so the host cannot retry a parked account', async () => {
    const { rateLimits, fetchInactiveClaudeAccountsOnOpen } = rateLimitsSpies()

    await controllerWith(rateLimits).refreshForMobileSubscriber()

    expect(fetchInactiveClaudeAccountsOnOpen).toHaveBeenCalledTimes(1)
    expect(fetchInactiveClaudeAccountsOnOpen.mock.calls[0]).toEqual([])
  })
})

import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { RateLimitService } from './rate-limit-service'

const { readCopilotUsageForTarget } = vi.hoisted(() => ({ readCopilotUsageForTarget: vi.fn() }))

vi.mock('../providers/copilot/copilot-wsl-usage', () => ({ readCopilotUsageForTarget }))
vi.mock('../providers/grok/grok-auth', () => ({
  readGrokAuthSession: () => ({ status: 'missing' })
}))
vi.mock('../../minimax/minimax-cookie-store', () => ({
  hasMiniMaxSessionCookie: async () => false
}))
vi.mock('../../minimax/minimax-api-key-store', () => ({ hasMiniMaxApiKey: async () => false }))
vi.mock('../../zcode/zcode-plan-api-key-store', () => ({ hasZcodePlanApiKey: async () => false }))

const copilot: ProviderRateLimits = {
  provider: 'copilot',
  session: null,
  weekly: null,
  buckets: [],
  updatedAt: 1,
  error: null,
  status: 'ok'
}
const ubuntu = { runtime: 'wsl', wslDistro: 'Ubuntu' } as const
const realPlatform = process.platform

function setPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { value: platform, configurable: true })
}

beforeEach(() => {
  setPlatform('win32')
  readCopilotUsageForTarget.mockReset()
})
afterEach(() => setPlatform(realPlatform))

it("reads a WSL distro's Copilot usage as its System default, even if Claude's selection moves", async () => {
  readCopilotUsageForTarget.mockResolvedValue(copilot)
  let selected = 'a'
  const read = await new RateLimitService().readUsageForRuntimeTarget(ubuntu, ['copilot'], () => {
    selected = selected === 'a' ? 'b' : 'a'
    return { claude: selected, codex: null }
  })
  expect(read).toEqual({ copilot: { accountId: null, reading: copilot } })
  expect(readCopilotUsageForTarget).toHaveBeenCalledWith(ubuntu, expect.any(AbortSignal))
})

it('keeps a failed distro Copilot read attributed so the slot shows the error', async () => {
  readCopilotUsageForTarget.mockRejectedValue(new Error('Could not read WSL (Ubuntu)'))
  const read = await new RateLimitService().readUsageForRuntimeTarget(ubuntu, ['copilot'], () => ({
    claude: null,
    codex: null
  }))
  expect(read.copilot?.accountId).toBeNull()
  expect(read.copilot?.reading?.status).toBe('error')
})

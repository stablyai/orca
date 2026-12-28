import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  ProviderRateLimits,
  RateLimitRuntimeTarget
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import type * as CopilotWslUsageModule from '../providers/copilot/copilot-wsl-usage'
import { CopilotWslProbeError } from '../providers/copilot/copilot-wsl-usage'
import { RuntimeTargetUsageReader } from './runtime-target-usage-reader'

const readCopilotUsageForTargetMock =
  vi.fn<
    (target: RateLimitRuntimeTarget, signal: AbortSignal) => Promise<ProviderRateLimits | null>
  >()

vi.mock('../providers/copilot/copilot-wsl-usage', async (importOriginal) => {
  const actual = await importOriginal<typeof CopilotWslUsageModule>()
  return {
    ...actual,
    readCopilotUsageForTarget: (target: RateLimitRuntimeTarget, signal: AbortSignal) =>
      readCopilotUsageForTargetMock(target, signal)
  }
})

const ORIGINAL_PLATFORM = process.platform
const WSL_TARGET: RateLimitRuntimeTarget = { runtime: 'wsl', wslDistro: 'Ubuntu' }

function makeReader(options?: {
  enabled?: boolean
  providerController?: AbortController
}): RuntimeTargetUsageReader {
  const controller = options?.providerController ?? new AbortController()
  return new RuntimeTargetUsageReader({
    providerUsageAbortSignal: () => controller.signal,
    isProviderUsageEnabled: () => options?.enabled ?? true,
    isClaudeOAuthUsageEnabled: () => true,
    networkProxySettings: () => undefined,
    prepareClaudeAuth: () => undefined,
    resolveCodexHome: async () => ({ skip: true, homePath: null })
  })
}

const emptySelection = () => ({ claude: null, codex: null })

describe('RuntimeTargetUsageReader (WSL Copilot probe outcomes)', () => {
  beforeEach(() => {
    readCopilotUsageForTargetMock.mockReset()
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
  })

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: ORIGINAL_PLATFORM, configurable: true })
  })

  it('marks a CopilotWslProbeError as probeFailed with a null reading', async () => {
    readCopilotUsageForTargetMock.mockRejectedValueOnce(new CopilotWslProbeError('Ubuntu'))

    const result = await makeReader().read(WSL_TARGET, ['copilot'], emptySelection)

    expect(result.copilot).toEqual({
      accountId: null,
      reading: null,
      probeFailed: true
    })
  })

  it('keeps stopped-distro null distinct from probeFailed', async () => {
    readCopilotUsageForTargetMock.mockResolvedValueOnce(null)

    const result = await makeReader().read(WSL_TARGET, ['copilot'], emptySelection)

    expect(result.copilot).toEqual({
      accountId: null,
      reading: null
    })
    expect(result.copilot?.probeFailed).toBeUndefined()
  })

  it('keeps policy-skip distinct from probeFailed', async () => {
    const result = await makeReader({ enabled: false }).read(
      WSL_TARGET,
      ['copilot'],
      emptySelection,
      false
    )

    expect(readCopilotUsageForTargetMock).not.toHaveBeenCalled()
    expect(result.copilot).toEqual({
      accountId: null,
      reading: null,
      automaticUsageOff: true
    })
    expect(result.copilot?.probeFailed).toBeUndefined()
  })

  it('keeps provider abort distinct from probeFailed even if the probe fails concurrently', async () => {
    const providerController = new AbortController()
    readCopilotUsageForTargetMock.mockImplementationOnce(async () => {
      providerController.abort()
      throw new CopilotWslProbeError('Ubuntu')
    })

    const result = await makeReader({ providerController }).read(
      WSL_TARGET,
      ['copilot'],
      emptySelection
    )

    expect(result.copilot).toEqual({
      accountId: null,
      reading: null
    })
    expect(result.copilot?.probeFailed).toBeUndefined()
  })

  it('marks a Copilot read deadline timeout as probeFailed', async () => {
    const deadlineController = new AbortController()
    const timeoutSpy = vi
      .spyOn(AbortSignal, 'timeout')
      .mockReturnValueOnce(deadlineController.signal)
    readCopilotUsageForTargetMock.mockImplementationOnce(async () => {
      deadlineController.abort(new DOMException('Timed out', 'TimeoutError'))
      return null
    })

    try {
      const result = await makeReader().read(WSL_TARGET, ['copilot'], emptySelection)

      expect(result.copilot).toEqual({
        accountId: null,
        reading: null,
        probeFailed: true
      })
    } finally {
      timeoutSpy.mockRestore()
    }
  })
})

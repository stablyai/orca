import { describe, expect, it, vi } from 'vitest'
import type { CopilotUsageResolution } from './copilot-fetcher'
import { CopilotWslProbeError, readWslCopilotUsage, type CopilotWslDeps } from './copilot-wsl-usage'

function makeDeps(overrides: Partial<CopilotWslDeps> = {}): CopilotWslDeps {
  return {
    runningState: vi.fn(async () => 'running' as const),
    run: vi.fn(async () => ({
      code: 0,
      stdout: '',
      timedOut: false,
      outputTruncated: false
    })),
    resolve: vi.fn(async (): Promise<CopilotUsageResolution> => ({
      configured: false,
      rateLimits: {
        provider: 'copilot',
        session: null,
        weekly: null,
        monthly: null,
        buckets: [],
        updatedAt: 1,
        error: 'No GitHub Copilot CLI sign-in found on this computer.',
        status: 'unavailable',
        usageMetadata: { source: 'cli', failureKind: 'missing-credentials' }
      },
      accountStatus: {
        signedIn: false,
        login: null,
        host: null,
        planType: null,
        source: null,
        mismatchLogin: null,
        error: null
      }
    })),
    ...overrides
  }
}

describe('readWslCopilotUsage', () => {
  it('returns null without spawning wsl.exe when the distro is not running', async () => {
    const deps = makeDeps({ runningState: vi.fn(async () => 'stopped' as const) })

    const result = await readWslCopilotUsage('Ubuntu', new AbortController().signal, deps)

    expect(result).toBeNull()
    expect(deps.run).not.toHaveBeenCalled()
  })

  it('returns missing-credentials when the distro has no Copilot config file', async () => {
    const deps = makeDeps()

    const result = await readWslCopilotUsage('Ubuntu', new AbortController().signal, deps)

    expect(result).toMatchObject({
      provider: 'copilot',
      status: 'unavailable',
      usageMetadata: { failureKind: 'missing-credentials' }
    })
    expect(result?.error).toContain('WSL (Ubuntu)')
  })

  it.each([
    ['non-zero exit', { code: 1, stdout: '', timedOut: false, outputTruncated: false }],
    ['timeout', { code: null, stdout: '', timedOut: true, outputTruncated: false }],
    ['truncated output', { code: 0, stdout: '', timedOut: false, outputTruncated: true }]
  ])(
    'throws CopilotWslProbeError on %s before distro sign-in can be determined',
    async (_label, runResult) => {
      const deps = makeDeps({ run: vi.fn(async () => runResult) })

      await expect(
        readWslCopilotUsage('Ubuntu', new AbortController().signal, deps)
      ).rejects.toThrow(CopilotWslProbeError)
      expect(deps.resolve).not.toHaveBeenCalled()
    }
  )

  it('returns null instead of throwing when aborted while reading the distro config', async () => {
    const controller = new AbortController()
    const deps = makeDeps({
      run: vi.fn(async () => {
        controller.abort()
        return { code: 1, stdout: '', timedOut: false, outputTruncated: false }
      })
    })

    const result = await readWslCopilotUsage('Ubuntu', controller.signal, deps)

    expect(result).toBeNull()
    expect(deps.resolve).not.toHaveBeenCalled()
  })
})

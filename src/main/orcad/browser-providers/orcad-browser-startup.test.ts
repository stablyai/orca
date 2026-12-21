import { afterEach, describe, expect, it, vi } from 'vitest'
import { BrowserError } from '../../browser/browser-error'
import type { RuntimeBrowserCommandHost } from '../../runtime/browser/commands/browser-command-contracts'
import {
  createRuntimeBrowserCommands,
  setRuntimeBrowserCommandsFactory
} from '../../runtime/browser/installation/runtime-browser-commands-factory'
import type * as providerModule from './orcad-browser-provider'
import {
  OrcadBrowserCleanupError,
  resolveOrcadBrowserProvider,
  type OrcadBrowserProvider
} from './orcad-browser-provider'
import { startOrcadBrowserProvider } from './orcad-browser-startup'

vi.mock('./orcad-browser-provider', async (importOriginal) => {
  const actual = await importOriginal<typeof providerModule>()
  return {
    ...actual,
    resolveOrcadBrowserProvider: vi.fn()
  }
})

const mockedResolve = vi.mocked(resolveOrcadBrowserProvider)

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 10; i += 1) {
    await Promise.resolve()
  }
}

afterEach(() => {
  setRuntimeBrowserCommandsFactory(null)
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('orcad browser startup recovery', () => {
  it('retries a failed startup resolution on the next command after the cooldown', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000_000)

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test invokes only tabCreate on the resolved provider.
    const healthyProvider = {
      kind: 'electron',
      isAvailable: () => true,
      factory: () => ({ tabCreate: async () => 'made-it' }),
      stop: async () => {},
      supportsEngineCapability: () => false,
      getEngineDefaultProfileId: async () => null
    } as unknown as OrcadBrowserProvider

    mockedResolve.mockResolvedValueOnce(null).mockResolvedValueOnce(healthyProvider)

    const startup = startOrcadBrowserProvider({ userDataPath: '/tmp/orca-test-76276' })
    await startup.ready
    expect(mockedResolve).toHaveBeenCalledTimes(1)

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: forwarded command path does not inspect host members before throwing or invoking factory.
    const commands = createRuntimeBrowserCommands({} as RuntimeBrowserCommandHost) as unknown as {
      tabCreate(): Promise<string>
    }

    // Immediate retry must stay blocked by the cooldown.
    let firstError: unknown
    try {
      commands.tabCreate()
    } catch (error) {
      firstError = error
    }
    expect(firstError).toBeInstanceOf(BrowserError)
    const firstErrorCode = firstError instanceof BrowserError ? firstError.code : undefined
    expect(firstErrorCode).toBe('browser_unavailable')
    await flushMicrotasks()
    expect(mockedResolve).toHaveBeenCalledTimes(1)

    // Past the cooldown, the next command fails immediately and triggers background resolution.
    vi.setSystemTime(1_000_000 + 31_000)
    expect(() => commands.tabCreate()).toThrow(BrowserError)
    await flushMicrotasks()
    expect(mockedResolve).toHaveBeenCalledTimes(2)

    await expect(commands.tabCreate()).resolves.toBe('made-it')
    await startup.stop()
  })

  it('reports an earlier cleanup failure from stop even after a successful retry', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000_000)

    const cleanupFailure = new Error('sidecar stop failed')
    const cleanupFailedResolution = new OrcadBrowserCleanupError(
      [new Error('boot failed'), cleanupFailure],
      'orcad_browser_cleanup_failed'
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test invokes only tabCreate and stop on the resolved provider.
    const healthyProvider = {
      kind: 'electron',
      isAvailable: () => true,
      factory: () => ({ tabCreate: async () => 'made-it' }),
      stop: async () => {},
      supportsEngineCapability: () => false,
      getEngineDefaultProfileId: async () => null
    } as unknown as OrcadBrowserProvider

    mockedResolve
      .mockRejectedValueOnce(cleanupFailedResolution)
      .mockResolvedValueOnce(healthyProvider)

    const startup = startOrcadBrowserProvider({ userDataPath: '/tmp/orca-test-76276' })
    // ready resolves even when resolution fails; the failure surfaces through stop().
    await startup.ready

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: forwarded command path does not inspect host members before throwing or invoking factory.
    const commands = createRuntimeBrowserCommands({} as RuntimeBrowserCommandHost) as unknown as {
      tabCreate(): Promise<string>
    }

    vi.setSystemTime(1_000_000 + 31_000)
    expect(() => commands.tabCreate()).toThrow(BrowserError)
    await flushMicrotasks()
    await expect(commands.tabCreate()).resolves.toBe('made-it')

    // A successful retry must not erase the earlier unresolved cleanup failure.
    await expect(startup.stop()).rejects.toBe(cleanupFailure)
  })

  it('waits for an in-flight background retry before stopping the provider', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(2_000_000)

    let releaseRetry: (provider: OrcadBrowserProvider) => void = () => {}
    const retryGate = new Promise<OrcadBrowserProvider>((resolve) => {
      releaseRetry = resolve
    })
    const stopSpy = vi.fn(async () => {})
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test asserts only stop scheduling on the resolved provider.
    const healthyProvider = {
      kind: 'electron',
      isAvailable: () => true,
      factory: () => ({ tabCreate: async () => 'made-it' }),
      stop: stopSpy,
      supportsEngineCapability: () => false,
      getEngineDefaultProfileId: async () => null
    } as unknown as OrcadBrowserProvider

    mockedResolve.mockResolvedValueOnce(null).mockImplementationOnce(() => retryGate)

    const startup = startOrcadBrowserProvider({ userDataPath: '/tmp/orca-test-76276' })
    await startup.ready

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: forwarded command path does not inspect host members before throwing or invoking factory.
    const commands = createRuntimeBrowserCommands({} as RuntimeBrowserCommandHost) as unknown as {
      tabCreate(): Promise<string>
    }

    vi.setSystemTime(2_000_000 + 31_000)
    expect(() => commands.tabCreate()).toThrow(BrowserError)
    await flushMicrotasks()

    const stopping = startup.stop().then(() => undefined)
    await flushMicrotasks()
    // Shutdown must join the pending retry: no provider stop, no early resolution.
    expect(stopSpy).not.toHaveBeenCalled()

    releaseRetry(healthyProvider)
    await flushMicrotasks()
    await stopping
    expect(stopSpy).toHaveBeenCalledTimes(1)
  })
})

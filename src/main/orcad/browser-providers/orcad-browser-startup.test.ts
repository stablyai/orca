import { rm } from 'node:fs/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeBrowserCommandHost } from '../../runtime/browser/commands/browser-command-contracts'
import type { RuntimeBrowserCommands } from '../../runtime/browser/commands/browser-commands'
import {
  createRuntimeBrowserCommands,
  runtimeBrowserCommandsFactoryIsAvailable,
  setRuntimeBrowserCommandsFactory,
  setRuntimeBrowserUnavailableCause
} from '../../runtime/browser/installation/runtime-browser-commands-factory'
import * as browserProviderModule from './orcad-browser-provider'
import { startOrcadBrowserProvider } from './orcad-browser-startup'

const tempDirs: string[] = []

afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  setRuntimeBrowserCommandsFactory(null)
  setRuntimeBrowserUnavailableCause(null)
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

function minimalHost(options: { pairedVolunteer?: boolean } = {}): RuntimeBrowserCommandHost {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests only exercise commands reading these registries.
  return {
    getRuntimeBrowserPageRegistry: () => ({
      everyPage: () => [],
      pagesOf: () => [],
      pagesNamed: () => [],
      selectedPage: () => null
    }),
    getBrowserHostRequestRegistry: () => ({
      hasVolunteer: () => options.pairedVolunteer === true
    }),
    getBrowserHostLeaseRegistry: () => ({ everyLease: () => [] }),
    getDesktopBrowserBridgeRegistry: () => ({ hasAttachment: () => false })
  } as unknown as RuntimeBrowserCommandHost
}

function fakeProvider(
  stop = vi.fn(async () => undefined)
): browserProviderModule.OrcadBrowserProvider {
  return {
    kind: 'electron',
    isAvailable: () => true,
    factory: () =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the invoked methods are needed.
      ({
        browserTabList: async () => ({ tabs: [{ browserPageId: 'p1', active: true }] }),
        browserGoto: async () => ({ url: 'https://example.test/' })
      }) as unknown as RuntimeBrowserCommands,
    stop
  }
}

describe('orcad browser startup recovery', () => {
  it('coalesces concurrent commands into one recovery after cooldown and backs off on repeated failure', async () => {
    vi.useFakeTimers()

    let attempt = 0
    let releaseRetry!: (provider: browserProviderModule.OrcadBrowserProvider | null) => void
    vi.spyOn(browserProviderModule, 'resolveOrcadBrowserProvider').mockImplementation(async () => {
      attempt += 1
      if (attempt <= 2) {
        return null
      }
      return new Promise((resolve) => {
        releaseRetry = resolve
      })
    })

    const handle = startOrcadBrowserProvider({ userDataPath: '/tmp/unused-orcad-test' })
    await handle.ready
    const commands = createRuntimeBrowserCommands(minimalHost())

    // Immediate command after boot failure stays within cooldown.
    await expect(commands.browserTabList({})).rejects.toMatchObject({ code: 'browser_unavailable' })
    expect(attempt).toBe(1)

    // After first cooldown, a failed retry doubles the backoff window.
    await vi.advanceTimersByTimeAsync(30_000)
    await expect(commands.browserTabList({})).rejects.toMatchObject({ code: 'browser_unavailable' })
    expect(attempt).toBe(2)

    await vi.advanceTimersByTimeAsync(30_000)
    await expect(commands.browserTabList({})).rejects.toMatchObject({ code: 'browser_unavailable' })
    expect(attempt).toBe(2)

    // After the doubled window, concurrent commands share one recovery and both succeed.
    await vi.advanceTimersByTimeAsync(30_000)
    const listCall = commands.browserTabList({})
    const gotoCall = commands.browserGoto({ url: 'https://example.test/' })
    await vi.advanceTimersByTimeAsync(0)
    expect(attempt).toBe(3)

    const stop = vi.fn(async () => undefined)
    releaseRetry(fakeProvider(stop))
    await expect(listCall).resolves.toEqual({ tabs: [{ browserPageId: 'p1', active: true }] })
    await expect(gotoCall).resolves.toEqual({ url: 'https://example.test/' })
    expect(runtimeBrowserCommandsFactoryIsAvailable()).toBe(true)

    await handle.stop()
    expect(stop).toHaveBeenCalledTimes(1)
  })

  it('aborts and awaits an in-flight retry on stop() and stops a late-resolved provider', async () => {
    vi.useFakeTimers()

    let retrySignal: AbortSignal | undefined
    let finishRetry!: (provider: browserProviderModule.OrcadBrowserProvider | null) => void
    vi.spyOn(browserProviderModule, 'resolveOrcadBrowserProvider')
      .mockImplementationOnce(async () => null)
      .mockImplementationOnce(async ({ signal }) => {
        retrySignal = signal
        return new Promise((resolve) => {
          finishRetry = resolve
        })
      })

    const handle = startOrcadBrowserProvider({ userDataPath: '/tmp/unused-orcad-test' })
    await handle.ready
    await vi.advanceTimersByTimeAsync(30_000)

    const commands = createRuntimeBrowserCommands(minimalHost())
    const commandError = commands.browserTabList({}).catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(0)
    expect(retrySignal?.aborted).toBe(false)

    let stopResolved = false
    const stopPromise = handle.stop().then(() => {
      stopResolved = true
    })
    expect(retrySignal?.aborted).toBe(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(stopResolved).toBe(false)
    await expect(commandError).resolves.toMatchObject({ code: 'browser_unavailable' })

    const lateStop = vi.fn(async () => undefined)
    finishRetry(fakeProvider(lateStop))
    await stopPromise
    expect(stopResolved).toBe(true)
    expect(lateStop).toHaveBeenCalledTimes(1)
  })

  it('treats cleanup failures as terminal and never spawns another provider over them', async () => {
    vi.useFakeTimers()

    let attempts = 0
    const cleanupError = new browserProviderModule.OrcadBrowserCleanupError(
      [new Error('start failed'), new Error('stop failed')],
      'orcad_browser_cleanup_failed'
    )
    vi.spyOn(browserProviderModule, 'resolveOrcadBrowserProvider').mockImplementation(async () => {
      attempts += 1
      throw cleanupError
    })

    const handle = startOrcadBrowserProvider({ userDataPath: '/tmp/unused-orcad-test' })
    await handle.ready
    await vi.advanceTimersByTimeAsync(10 * 60_000)

    const commands = createRuntimeBrowserCommands(minimalHost())
    expect(() => commands.browserTabList({})).toThrow(/Browser automation is unavailable/)
    expect(attempts).toBe(1)
    await expect(handle.stop()).rejects.toBe(cleanupError)
  })

  it('settles an aborted or timed-out caller without cancelling shared background recovery', async () => {
    vi.useFakeTimers()

    let retrySignal: AbortSignal | undefined
    let finishRetry!: (provider: browserProviderModule.OrcadBrowserProvider | null) => void
    let attempts = 0
    vi.spyOn(browserProviderModule, 'resolveOrcadBrowserProvider').mockImplementation(
      async ({ signal }) => {
        attempts += 1
        if (attempts === 1) {
          return null
        }
        retrySignal = signal
        return new Promise((resolve) => {
          finishRetry = resolve
        })
      }
    )

    const handle = startOrcadBrowserProvider({ userDataPath: '/tmp/unused-orcad-test' })
    await handle.ready
    await vi.advanceTimersByTimeAsync(30_000)

    const commands = createRuntimeBrowserCommands(minimalHost())
    const callerAbort = new AbortController()
    const abortedCall = commands
      .browserEval({ expression: '1' }, callerAbort.signal)
      .catch((error: unknown) => error)
    const timedOutCall = commands.browserTabList({}).catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(0)
    expect(attempts).toBe(2)

    callerAbort.abort(new Error('caller cancelled'))
    await expect(abortedCall).resolves.toMatchObject({ message: 'caller cancelled' })
    expect(retrySignal?.aborted).toBe(false)

    await vi.advanceTimersByTimeAsync(10_000)
    await expect(timedOutCall).resolves.toMatchObject({ code: 'browser_unavailable' })
    expect(retrySignal?.aborted).toBe(false)

    const stop = vi.fn(async () => undefined)
    finishRetry(fakeProvider(stop))
    await vi.advanceTimersByTimeAsync(0)
    await expect(commands.browserTabList({})).resolves.toEqual({
      tabs: [{ browserPageId: 'p1', active: true }]
    })
    expect(attempts).toBe(2)

    await handle.stop()
    expect(stop).toHaveBeenCalledTimes(1)
  })
})

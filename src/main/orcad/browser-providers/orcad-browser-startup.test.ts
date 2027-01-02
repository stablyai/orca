import { rm } from 'node:fs/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeBrowserCommandHost } from '../../runtime/browser/commands/browser-command-contracts'
import type { RuntimeBrowserCommands } from '../../runtime/browser/commands/browser-commands'
import type { BrowserIdentityModeSnapshot } from '#shared/browser/identity/browser-user-agent-mode'
import { BROWSER_SCREENCAST_LOCAL_STREAM_RUNTIME_CAPABILITY } from '#shared/browser/runtime/browser-runtime-capabilities'
import {
  createRuntimeBrowserCommands,
  runtimeBrowserCommandsFactoryIsAvailable,
  runtimeBrowserCommandsFactoryIsHeadless,
  runtimeBrowserCommandsFactorySupportsEngineCapability,
  runtimeBrowserEngineIdentity,
  runtimeBrowserUnavailableCause,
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
    getAgentBrowserBridge: () => null,
    getRuntimeBrowserPageRegistry: () => ({
      everyPage: () => [],
      pagesOf: () => [],
      pagesNamed: () => [],
      selectedPage: () => null,
      getPage: () => undefined,
      personPick: () => null
    }),
    getBrowserHostRequestRegistry: () => ({
      hasVolunteer: () => options.pairedVolunteer === true
    }),
    getBrowserHostLeaseRegistry: () => ({ everyLease: () => [] }),
    getDesktopBrowserBridgeRegistry: () => ({ hasAttachment: () => false })
  } as unknown as RuntimeBrowserCommandHost
}

function fakeProvider(
  stop: () => Promise<void> = vi.fn(async () => undefined),
  overrides: {
    kind?: 'electron' | 'chromium'
    isAvailable?: () => boolean
    supportsEngineCapability?: (capability: string) => boolean
    getOpenPageCount?: () => number
    onActivityChanged?: (listener: () => void) => () => void
    onUnexpectedExit?: (listener: () => void) => () => void
    identity?: browserProviderModule.OrcadBrowserProvider['identity']
    commands?: Record<string, (...args: unknown[]) => unknown>
  } = {}
): browserProviderModule.OrcadBrowserProvider {
  return {
    kind: overrides.kind ?? 'electron',
    isAvailable: overrides.isAvailable ?? (() => true),
    supportsEngineCapability: overrides.supportsEngineCapability,
    getOpenPageCount: overrides.getOpenPageCount,
    onActivityChanged: overrides.onActivityChanged,
    onUnexpectedExit: overrides.onUnexpectedExit,
    identity: overrides.identity,
    factory: () =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the invoked methods are needed.
      ({
        browserTabList: async () => ({ tabs: [{ browserPageId: 'p1', active: true }] }),
        browserGoto: async () => ({ url: 'https://example.test/' }),
        browserTabCreate: async () => ({ browserPageId: 'p1' }),
        browserTabClose: async () => ({ closed: true }),
        browserProfileList: async () => ({ profiles: [], defaultProfileId: null }),
        ...overrides.commands
      }) as unknown as RuntimeBrowserCommands,
    stop
  }
}

describe('orcad browser startup recovery (eager mode)', () => {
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

    const handle = startOrcadBrowserProvider({
      userDataPath: '/tmp/unused-orcad-test',
      mode: 'eager'
    })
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

    const handle = startOrcadBrowserProvider({
      userDataPath: '/tmp/unused-orcad-test',
      mode: 'eager'
    })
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

    const handle = startOrcadBrowserProvider({
      userDataPath: '/tmp/unused-orcad-test',
      mode: 'eager'
    })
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

    const handle = startOrcadBrowserProvider({
      userDataPath: '/tmp/unused-orcad-test',
      mode: 'eager'
    })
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

  it('keeps eager mode warm without idle shutdown even with 0 open pages', async () => {
    vi.useFakeTimers()

    const stop = vi.fn(async () => undefined)
    const resolveSpy = vi
      .spyOn(browserProviderModule, 'resolveOrcadBrowserProvider')
      .mockResolvedValue(fakeProvider(stop, { getOpenPageCount: () => 0 }))

    const handle = startOrcadBrowserProvider({
      userDataPath: '/tmp/unused-orcad-test',
      mode: 'eager',
      idleTimeoutMs: 5_000
    })
    await handle.ready
    expect(resolveSpy).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(60_000)
    expect(stop).not.toHaveBeenCalled()

    await handle.stop()
    expect(stop).toHaveBeenCalledTimes(1)
  })
})

describe('orcad on-demand browser sidecar lifecycle', () => {
  it('probes availability at startup without launching the sidecar and answers dormant read-only/close queries without waking it', async () => {
    const probeSpy = vi
      .spyOn(browserProviderModule, 'probeOrcadBrowserProvider')
      .mockResolvedValue({
        available: true,
        kind: 'electron',
        executablePath: '/Applications/Orca.app/Contents/MacOS/Orca'
      })
    const resolveSpy = vi
      .spyOn(browserProviderModule, 'resolveOrcadBrowserProvider')
      .mockResolvedValue(fakeProvider())

    const handle = startOrcadBrowserProvider({
      userDataPath: '/tmp/unused-orcad-test',
      environment: {}
    })
    await handle.ready

    expect(probeSpy).toHaveBeenCalledTimes(1)
    expect(resolveSpy).not.toHaveBeenCalled()
    expect(runtimeBrowserCommandsFactoryIsAvailable()).toBe(true)
    expect(runtimeBrowserCommandsFactoryIsHeadless()).toBe(true)
    expect(
      runtimeBrowserCommandsFactorySupportsEngineCapability(
        BROWSER_SCREENCAST_LOCAL_STREAM_RUNTIME_CAPABILITY
      )
    ).toBe(true)
    expect(runtimeBrowserEngineIdentity()).not.toBeNull()
    // Reading capabilities and identity must not launch the sidecar.
    expect(resolveSpy).not.toHaveBeenCalled()

    const commands = createRuntimeBrowserCommands(minimalHost())
    await expect(commands.browserTabList({})).resolves.toEqual({ tabs: [] })
    await expect(commands.browserTabCurrent({})).rejects.toMatchObject({ code: 'browser_no_tab' })
    await expect(commands.browserTabShow({ page: 'missing' })).rejects.toMatchObject({
      code: 'browser_tab_not_found'
    })
    await expect(commands.browserTabSwitch({ page: 'missing' })).rejects.toMatchObject({
      code: 'browser_tab_not_found'
    })
    await expect(commands.browserTabClose({ page: 'missing' })).rejects.toMatchObject({
      code: 'browser_tab_not_found'
    })
    await expect(commands.browserCloseServerPagesOfMissingProfiles()).resolves.toBeUndefined()
    expect(resolveSpy).not.toHaveBeenCalled()

    await handle.stop()
  })

  it('coalesces concurrent first browser commands into one single-flight launch', async () => {
    vi.spyOn(browserProviderModule, 'probeOrcadBrowserProvider').mockResolvedValue({
      available: true,
      kind: 'electron',
      executablePath: '/opt/Orca/orca-ide'
    })

    let finishStart!: (provider: browserProviderModule.OrcadBrowserProvider) => void
    const resolveSpy = vi
      .spyOn(browserProviderModule, 'resolveOrcadBrowserProvider')
      .mockImplementation(
        () =>
          new Promise((resolve) => {
            finishStart = resolve
          })
      )

    const handle = startOrcadBrowserProvider({
      userDataPath: '/tmp/unused-orcad-test',
      environment: {}
    })
    await handle.ready
    expect(resolveSpy).not.toHaveBeenCalled()

    const commands = createRuntimeBrowserCommands(minimalHost())
    const createCall = commands.browserTabCreate({
      url: 'https://example.test/',
      placement: { kind: 'server' }
    })
    const gotoCall = commands.browserGoto({ url: 'https://example.test/' })
    const profileCall = commands.browserProfileList()
    await Promise.resolve()
    expect(resolveSpy).toHaveBeenCalledTimes(1)

    const stop = vi.fn(async () => undefined)
    finishStart(fakeProvider(stop))
    await expect(createCall).resolves.toEqual({ browserPageId: 'p1' })
    await expect(gotoCall).resolves.toEqual({ url: 'https://example.test/' })
    await expect(profileCall).resolves.toEqual({ profiles: [], defaultProfileId: null })
    expect(resolveSpy).toHaveBeenCalledTimes(1)

    await handle.stop()
    expect(stop).toHaveBeenCalledTimes(1)
  })

  it('shuts down after idle timeout with 0 open pages, resets on activity, defers during in-flight ops, and restarts cleanly on next command', async () => {
    vi.useFakeTimers()
    vi.spyOn(browserProviderModule, 'probeOrcadBrowserProvider').mockResolvedValue({
      available: true,
      kind: 'electron',
      executablePath: '/opt/Orca/orca-ide'
    })

    let openPages = 0
    const activityListeners = new Set<() => void>()
    const notifyActivity = (): void => {
      for (const listener of activityListeners) {
        listener()
      }
    }
    let releaseSlowOp: (() => void) | null = null
    const stops: ReturnType<typeof vi.fn>[] = []
    let launchCount = 0

    vi.spyOn(browserProviderModule, 'resolveOrcadBrowserProvider').mockImplementation(async () => {
      launchCount += 1
      const generation = launchCount
      const stop = vi.fn(async () => undefined)
      stops.push(stop)
      return fakeProvider(stop, {
        getOpenPageCount: () => openPages,
        onActivityChanged: (listener) => {
          activityListeners.add(listener)
          return () => activityListeners.delete(listener)
        },
        commands: {
          browserTabCreate: async () => {
            openPages += 1
            notifyActivity()
            return { browserPageId: `page-${generation}-${openPages}` }
          },
          browserTabClose: async () => {
            openPages = Math.max(0, openPages - 1)
            notifyActivity()
            return { closed: true }
          },
          browserProfileList: async () => {
            if (releaseSlowOp) {
              await new Promise<void>((resolve) => {
                const release = releaseSlowOp
                releaseSlowOp = () => {
                  release?.()
                  resolve()
                }
              })
            }
            return { profiles: [], defaultProfileId: null }
          },
          browserGoto: async () => ({ url: `https://gen-${generation}.test/` })
        }
      })
    })

    const handle = startOrcadBrowserProvider({
      userDataPath: '/tmp/unused-orcad-test',
      idleTimeoutMs: 5_000,
      environment: {}
    })
    await handle.ready

    const commands = createRuntimeBrowserCommands(minimalHost())
    await expect(
      commands.browserTabCreate({ url: 'https://a.test/', placement: { kind: 'server' } })
    ).resolves.toEqual({ browserPageId: 'page-1-1' })
    expect(launchCount).toBe(1)

    // With an open page, idle timeout must never shut down the sidecar.
    await vi.advanceTimersByTimeAsync(20_000)
    expect(stops[0]).not.toHaveBeenCalled()

    // Close the last page -> idle timer arms for 5s.
    await expect(commands.browserTabClose({ page: 'page-1-1' })).resolves.toEqual({ closed: true })
    await vi.advanceTimersByTimeAsync(4_000)
    expect(stops[0]).not.toHaveBeenCalled()

    // Activity before expiry resets the timer and an in-flight op defers shutdown past 5s.
    let slowDone!: () => void
    const slowSignal = new Promise<void>((resolve) => {
      slowDone = resolve
    })
    releaseSlowOp = slowDone
    const slowCall = commands.browserProfileList()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(stops[0]).not.toHaveBeenCalled()

    releaseSlowOp()
    releaseSlowOp = null
    await slowSignal
    await expect(slowCall).resolves.toEqual({ profiles: [], defaultProfileId: null })

    // Still alive 4s after slow op finishes, shuts down at 5s.
    await vi.advanceTimersByTimeAsync(4_000)
    expect(stops[0]).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(stops[0]).toHaveBeenCalledTimes(1)
    expect(runtimeBrowserCommandsFactoryIsAvailable()).toBe(true)

    // Dormant list returns empty without waking sidecar.
    await expect(commands.browserTabList({})).resolves.toEqual({ tabs: [] })
    expect(launchCount).toBe(1)

    // Next browser command seamlessly starts a fresh sidecar and uses its fresh commands instance.
    await expect(commands.browserGoto({ url: 'https://next.test/' })).resolves.toEqual({
      url: 'https://gen-2.test/'
    })
    expect(launchCount).toBe(2)

    await handle.stop()
    expect(stops[1]).toHaveBeenCalledTimes(1)
  })

  it('awaits an in-progress idle shutdown before launching a fresh sidecar for an incoming command', async () => {
    vi.useFakeTimers()
    vi.spyOn(browserProviderModule, 'probeOrcadBrowserProvider').mockResolvedValue({
      available: true,
      kind: 'electron',
      executablePath: '/opt/Orca/orca-ide'
    })

    let releaseFirstStop!: () => void
    let launchCount = 0
    const dyingGoto = vi.fn(async () => ({ url: 'https://dying.test/' }))
    const freshGoto = vi.fn(async () => ({ url: 'https://fresh.test/' }))
    const freshStop = vi.fn(async () => undefined)

    vi.spyOn(browserProviderModule, 'resolveOrcadBrowserProvider').mockImplementation(async () => {
      launchCount += 1
      if (launchCount === 1) {
        return fakeProvider(
          vi.fn(
            () =>
              new Promise<void>((resolve) => {
                releaseFirstStop = resolve
              })
          ),
          {
            getOpenPageCount: () => 0,
            commands: { browserGoto: dyingGoto }
          }
        )
      }
      return fakeProvider(freshStop, {
        getOpenPageCount: () => 0,
        commands: { browserGoto: freshGoto }
      })
    })

    const handle = startOrcadBrowserProvider({
      userDataPath: '/tmp/unused-orcad-test',
      idleTimeoutMs: 2_000,
      environment: {}
    })
    await handle.ready

    const commands = createRuntimeBrowserCommands(minimalHost())
    await expect(commands.browserGoto({ url: 'https://first.test/' })).resolves.toEqual({
      url: 'https://dying.test/'
    })
    expect(launchCount).toBe(1)

    // Trigger idle shutdown; stop is still in flight.
    await vi.advanceTimersByTimeAsync(2_000)

    // Incoming command arrives during 'stopping' — must NOT talk to dying provider or spawn early.
    const secondCall = commands.browserGoto({ url: 'https://second.test/' })
    await vi.advanceTimersByTimeAsync(0)
    expect(launchCount).toBe(1)
    expect(dyingGoto).toHaveBeenCalledTimes(1)

    // Complete first shutdown -> controller transitions cleanly and starts fresh sidecar.
    releaseFirstStop()
    await expect(secondCall).resolves.toEqual({ url: 'https://fresh.test/' })
    expect(launchCount).toBe(2)
    expect(freshGoto).toHaveBeenCalledTimes(1)

    await handle.stop()
    expect(freshStop).toHaveBeenCalledTimes(1)
  })

  it('recovers cleanly after an unexpected sidecar crash and respects dispose during starting', async () => {
    vi.useFakeTimers()
    vi.spyOn(browserProviderModule, 'probeOrcadBrowserProvider').mockResolvedValue({
      available: true,
      kind: 'electron',
      executablePath: '/opt/Orca/orca-ide'
    })

    const exitListeners = new Set<() => void>()
    let launchCount = 0
    const firstStop = vi.fn(async () => undefined)
    const secondStop = vi.fn(async () => undefined)
    let firstAlive = true

    vi.spyOn(browserProviderModule, 'resolveOrcadBrowserProvider').mockImplementation(async () => {
      launchCount += 1
      if (launchCount === 1) {
        return fakeProvider(firstStop, {
          isAvailable: () => firstAlive,
          onUnexpectedExit: (listener) => {
            exitListeners.add(listener)
            return () => exitListeners.delete(listener)
          },
          commands: { browserGoto: async () => ({ url: 'https://before-crash.test/' }) }
        })
      }
      return fakeProvider(secondStop, {
        commands: { browserGoto: async () => ({ url: 'https://recovered.test/' }) }
      })
    })

    const handle = startOrcadBrowserProvider({
      userDataPath: '/tmp/unused-orcad-test',
      idleTimeoutMs: 5_000,
      environment: {}
    })
    await handle.ready

    const commands = createRuntimeBrowserCommands(minimalHost())
    await expect(commands.browserGoto({ url: 'https://a.test/' })).resolves.toEqual({
      url: 'https://before-crash.test/'
    })

    // Simulate unexpected crash.
    firstAlive = false
    for (const listener of exitListeners) {
      listener()
    }
    await vi.advanceTimersByTimeAsync(0)
    expect(firstStop).toHaveBeenCalledTimes(1)

    // Next command recovers cleanly with a new sidecar.
    await expect(commands.browserGoto({ url: 'https://b.test/' })).resolves.toEqual({
      url: 'https://recovered.test/'
    })
    expect(launchCount).toBe(2)

    await handle.stop()
    expect(secondStop).toHaveBeenCalledTimes(1)
  })

  it('refuses activation cleanly in off mode without probing or launching', async () => {
    const probeSpy = vi.spyOn(browserProviderModule, 'probeOrcadBrowserProvider')
    const resolveSpy = vi.spyOn(browserProviderModule, 'resolveOrcadBrowserProvider')

    const handle = startOrcadBrowserProvider({
      userDataPath: '/tmp/unused-orcad-test',
      mode: 'off',
      environment: {}
    })
    await handle.ready

    expect(probeSpy).not.toHaveBeenCalled()
    expect(resolveSpy).not.toHaveBeenCalled()
    expect(runtimeBrowserCommandsFactoryIsAvailable()).toBe(false)
    expect(runtimeBrowserUnavailableCause()).toEqual({ reason: 'disabled' })
    expect(runtimeBrowserEngineIdentity()).toBeNull()

    const commands = createRuntimeBrowserCommands(minimalHost())
    expect(() => commands.browserGoto({ url: 'https://example.test/' })).toThrow(
      /Browser sidecar is disabled/
    )
    expect(resolveSpy).not.toHaveBeenCalled()

    await handle.stop()
  })

  it('disables idle shutdown in on-demand mode when ORCA_BROWSER_IDLE_TIMEOUT_MS=0', async () => {
    vi.useFakeTimers()
    vi.spyOn(browserProviderModule, 'probeOrcadBrowserProvider').mockResolvedValue({
      available: true,
      kind: 'electron',
      executablePath: '/opt/Orca/orca-ide'
    })
    const stop = vi.fn(async () => undefined)
    const resolveSpy = vi
      .spyOn(browserProviderModule, 'resolveOrcadBrowserProvider')
      .mockResolvedValue(fakeProvider(stop, { getOpenPageCount: () => 0 }))

    const handle = startOrcadBrowserProvider({
      userDataPath: '/tmp/unused-orcad-test',
      environment: { ORCA_BROWSER_IDLE_TIMEOUT_MS: '0' }
    })
    await handle.ready
    expect(resolveSpy).not.toHaveBeenCalled()

    const commands = createRuntimeBrowserCommands(minimalHost())
    await expect(commands.browserGoto({ url: 'https://warm.test/' })).resolves.toEqual({
      url: 'https://example.test/'
    })
    expect(resolveSpy).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(60 * 60_000)
    expect(stop).not.toHaveBeenCalled()

    await handle.stop()
    expect(stop).toHaveBeenCalledTimes(1)
  })

  it('wakes lazily on identity calls, resets to stopped on transient failure for retry, and disposes cleanly during starting/stopping', async () => {
    vi.useFakeTimers()
    vi.spyOn(browserProviderModule, 'probeOrcadBrowserProvider').mockResolvedValue({
      available: true,
      kind: 'electron',
      executablePath: '/opt/Orca/orca-ide'
    })

    let launchCount = 0
    const identitySnapshot: BrowserIdentityModeSnapshot = {
      state: 'valid',
      appliedMode: 'native',
      configuredMode: 'native',
      explicitSelection: false,
      restartRequired: false
    }
    const identityGet = vi.fn(async () => ({ identity: identitySnapshot }))
    let releaseSecondStop!: () => void
    const firstStop = vi.fn(async () => undefined)
    const secondStop = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          releaseSecondStop = resolve
        })
    )

    vi.spyOn(browserProviderModule, 'resolveOrcadBrowserProvider').mockImplementation(async () => {
      launchCount += 1
      if (launchCount === 1) {
        // Transient start failure resets back to stopped so a subsequent retry succeeds.
        return null
      }
      const stop = launchCount === 2 ? firstStop : secondStop
      return fakeProvider(stop, {
        getOpenPageCount: () => 0,
        identity: () => ({
          get: identityGet,
          set: vi.fn(async () => ({ ok: true as const, identity: identitySnapshot }))
        })
      })
    })

    const handle = startOrcadBrowserProvider({
      userDataPath: '/tmp/unused-orcad-test',
      idleTimeoutMs: 2_000,
      environment: {}
    })
    await handle.ready

    const lazyIdentity = runtimeBrowserEngineIdentity()
    expect(lazyIdentity).not.toBeNull()
    expect(launchCount).toBe(0)

    // First attempt fails transiently.
    await expect(lazyIdentity!.get()).rejects.toMatchObject({ code: 'browser_unavailable' })
    expect(launchCount).toBe(1)

    // After backoff cooldown, retry succeeds and serves identity, then idles down cleanly.
    await vi.advanceTimersByTimeAsync(30_000)
    await expect(lazyIdentity!.get()).resolves.toEqual({ identity: identitySnapshot })
    expect(launchCount).toBe(2)
    expect(identityGet).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(2_000)
    expect(firstStop).toHaveBeenCalledTimes(1)

    // Wake a third time, trigger idle shutdown, and dispose mid-stopping: dispose must await stop completion.
    await expect(lazyIdentity!.get()).resolves.toEqual({ identity: identitySnapshot })
    expect(launchCount).toBe(3)
    await vi.advanceTimersByTimeAsync(2_000)

    let disposed = false
    const disposePromise = handle.stop().then(() => {
      disposed = true
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(disposed).toBe(false)
    releaseSecondStop()
    await disposePromise
    expect(disposed).toBe(true)
    expect(secondStop).toHaveBeenCalledTimes(1)
  })

  it('probes executable availability without launching Electron or Chromium', async () => {
    const electronFound = await browserProviderModule.probeOrcadBrowserProvider({
      userDataPath: '/tmp/unused-orcad-test',
      environment: {},
      resolveInstalledElectronExecutable: async () => '/opt/Orca/orca-ide'
    })
    expect(electronFound).toEqual({
      available: true,
      kind: 'electron',
      executablePath: '/opt/Orca/orca-ide'
    })

    const unconfigured = await browserProviderModule.probeOrcadBrowserProvider({
      userDataPath: '/tmp/unused-orcad-test',
      environment: {},
      resolveInstalledElectronExecutable: async () => null
    })
    expect(unconfigured).toEqual({
      available: false,
      kind: null,
      cause: { reason: 'unconfigured' }
    })
    expect(runtimeBrowserUnavailableCause()).toEqual({ reason: 'unconfigured' })

    const missingDriver = await browserProviderModule.probeOrcadBrowserProvider({
      userDataPath: '/tmp/unused-orcad-test',
      environment: { ORCA_BROWSER_EXECUTABLE: '/usr/bin/chromium' },
      resolveInstalledElectronExecutable: async () => null,
      resolveAgentBrowserBinary: () => null
    })
    expect(missingDriver).toEqual({
      available: false,
      kind: null,
      cause: { reason: 'driver_missing' }
    })
  })
})

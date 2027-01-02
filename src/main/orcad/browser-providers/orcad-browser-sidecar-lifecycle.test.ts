import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BrowserIdentityModeSnapshot } from '#shared/browser/identity/browser-user-agent-mode'
import {
  BROWSER_FIND_IN_PAGE_RUNTIME_CAPABILITY,
  BROWSER_GOOGLE_COOKIE_CLEAR_CAPABILITY,
  BROWSER_PROFILE_COOKIE_CLEAR_CAPABILITY,
  BROWSER_SCREENCAST_LOCAL_STREAM_RUNTIME_CAPABILITY,
  BROWSER_TAB_PROFILE_SWITCH_RUNTIME_CAPABILITY
} from '#shared/browser/runtime/browser-runtime-capabilities'
import type { RuntimeBrowserCommandHost } from '../../runtime/browser/commands/browser-command-contracts'
import type { RuntimeBrowserCommands } from '../../runtime/browser/commands/browser-commands'
import { RuntimeBrowserPageRegistry } from '../../runtime/browser/client-pages/runtime-browser-page-registry'
import {
  createRuntimeBrowserCommands,
  runtimeBrowserCommandsFactoryIsAvailable,
  runtimeBrowserCommandsFactorySupportsEngineCapability,
  runtimeBrowserEngineIdentity,
  runtimeBrowserUnavailableCause,
  setRuntimeBrowserCommandsFactory,
  setRuntimeBrowserUnavailableCause
} from '../../runtime/browser/installation/runtime-browser-commands-factory'
import * as browserProviderModule from './orcad-browser-provider'
import { startOrcadBrowserProvider } from './orcad-browser-startup'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  setRuntimeBrowserCommandsFactory(null)
  setRuntimeBrowserUnavailableCause(null)
})

function createPairedHost(): {
  host: RuntimeBrowserCommandHost
  pairedPageCreations: { browserProfileId: string; browserPageId: string }[]
} {
  const pairedPageCreations: { browserProfileId: string; browserPageId: string }[] = []
  const lease = {
    browserHostClientId: 'desktop-host-1',
    pairedDeviceId: 'device-1',
    capabilities: ['browser.host.webview.v1', 'browser.client.automation.v1'],
    status: 'active',
    registeredAt: 1,
    browserHostGeneration: 1
  }
  const pages = new RuntimeBrowserPageRegistry()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests only exercise browser tab creation and registry hooks.
  const host = {
    getAgentBrowserBridge: () => null,
    resolveBrowserWorkspace: async (selector: string) => ({
      id: selector,
      hostId: 'local',
      path: '/tmp/wt'
    }),
    resolveBrowserNetworkExecutionHost: async () => ({ kind: 'local' }),
    getPairedDeviceName: () => 'Paired Mac',
    markHeadlessBrowserSessionTabActive: () => undefined,
    notifyHeadlessBrowserSessionTabsChanged: () => undefined,
    notifyBrowserPageList: () => undefined,
    retireRuntimeOwnedBrowserSessionTab: () => undefined,
    publishHeadlessBrowserSessionTab: async () => undefined,
    getRuntimeBrowserPageRegistry: () => pages,
    getBrowserHostRequestRegistry: () => ({
      hasVolunteer: () => true,
      volunteerDeviceIds: () => ['device-1'],
      request: async () => ({
        browserHostClientId: lease.browserHostClientId,
        pairedDeviceId: lease.pairedDeviceId
      })
    }),
    getBrowserHostLeaseRegistry: () => ({
      authorityRuntimeId: 'runtime-1',
      authorityEpoch: 1,
      everyLease: () => [lease],
      select: () => lease,
      getLease: (id: string) => (id === lease.browserHostClientId ? lease : undefined),
      createClientPage: async (input: {
        browserPageId: string
        browserHostClientId: string
        browserProfileId: string
        committed?: (placement: unknown) => void
      }) => {
        const placement = {
          kind: 'client',
          authorityRuntimeId: 'runtime-1',
          authorityEpoch: 1,
          browserHostClientId: input.browserHostClientId,
          browserHostGeneration: 1,
          pageHostGeneration: 1
        }
        pairedPageCreations.push({
          browserProfileId: input.browserProfileId,
          browserPageId: input.browserPageId
        })
        input.committed?.(placement)
        return placement
      },
      issueClientPageCommand: () => ({ promise: Promise.resolve({ ok: true }) })
    }),
    getDesktopBrowserBridgeRegistry: () => ({ hasAttachment: () => false })
  } as unknown as RuntimeBrowserCommandHost
  return { host, pairedPageCreations }
}

function fakeProvider(
  stop: () => Promise<void> = vi.fn(async () => undefined),
  overrides: {
    kind?: 'electron' | 'chromium'
    isAvailable?: () => boolean
    supportsEngineCapability?: (capability: string) => boolean
    getEngineDefaultProfileId?: () => Promise<string | null>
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
    getEngineDefaultProfileId: overrides.getEngineDefaultProfileId,
    getOpenPageCount: overrides.getOpenPageCount,
    onActivityChanged: overrides.onActivityChanged,
    onUnexpectedExit: overrides.onUnexpectedExit,
    identity: overrides.identity,
    factory: () =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only invoked methods are needed.
      ({
        browserTabList: async () => ({ tabs: [] }),
        browserGoto: async () => ({ url: 'https://example.test/' }),
        browserTabCreate: async () => ({ browserPageId: 'engine-page-1' }),
        browserTabClose: async () => ({ closed: true }),
        browserProfileList: async () => ({ profiles: [], defaultProfileId: null }),
        browserProfileClearGoogleCookies: async () => ({ cleared: true }),
        ...overrides.commands
      }) as unknown as RuntimeBrowserCommands,
    stop
  }
}

describe('orcad browser sidecar on-demand edge cases and capabilities', () => {
  it('preserves configured non-default profile before bypassing startup and keeps explicit default dormant', async () => {
    vi.useFakeTimers()
    vi.spyOn(browserProviderModule, 'probeOrcadBrowserProvider').mockResolvedValue({
      available: true,
      kind: 'electron',
      executablePath: '/opt/Orca/orca-ide'
    })

    let engineDefaultProfile: string | null = 'work'
    let launchCount = 0
    const engineCreates: unknown[] = []
    const stops: ReturnType<typeof vi.fn>[] = []

    vi.spyOn(browserProviderModule, 'resolveOrcadBrowserProvider').mockImplementation(async () => {
      launchCount += 1
      const stop = vi.fn(async () => undefined)
      stops.push(stop)
      return fakeProvider(stop, {
        supportsEngineCapability: () => true,
        getOpenPageCount: () => 0,
        getEngineDefaultProfileId: async () => engineDefaultProfile,
        commands: {
          browserTabCreate: async (params: unknown) => {
            engineCreates.push(params)
            return { browserPageId: `engine-page-${engineCreates.length}` }
          }
        }
      })
    })

    const handle = startOrcadBrowserProvider({
      userDataPath: '/tmp/unused-orcad-test',
      idleTimeoutMs: 2_000,
      environment: {}
    })
    await handle.ready

    const { host, pairedPageCreations } = createPairedHost()
    const commands = createRuntimeBrowserCommands(host)

    // 1. Dormant with explicit profileId: 'default' routes to paired desktop without waking sidecar.
    await commands.browserTabCreate({
      worktree: 'wt-1',
      url: 'https://default-explicit.test/',
      profileId: 'default'
    })
    expect(launchCount).toBe(0)
    expect(pairedPageCreations).toHaveLength(1)
    expect(engineCreates).toHaveLength(0)

    // 2. Dormant with omitted profileId & unknown default MUST wake sidecar and honor configured 'work' default.
    await expect(
      commands.browserTabCreate({ worktree: 'wt-1', url: 'https://work-first.test/' })
    ).resolves.toEqual({ browserPageId: 'engine-page-1' })
    expect(launchCount).toBe(1)
    expect(engineCreates).toHaveLength(1)
    expect(pairedPageCreations).toHaveLength(1)

    // 3. After idle shutdown, retained non-default 'work' still prevents bypassing into paired desktop.
    await vi.advanceTimersByTimeAsync(2_000)
    expect(stops[0]).toHaveBeenCalledTimes(1)

    await expect(
      commands.browserTabCreate({ worktree: 'wt-1', url: 'https://work-after-idle.test/' })
    ).resolves.toEqual({ browserPageId: 'engine-page-2' })
    expect(launchCount).toBe(2)
    expect(engineCreates).toHaveLength(2)
    expect(pairedPageCreations).toHaveLength(1)

    // 4. Once default profile is confirmed Default (null) and sidecar idles down, omitted profileId stays dormant.
    engineDefaultProfile = null
    await commands.browserProfileList()
    await vi.advanceTimersByTimeAsync(2_000)
    expect(stops[1]).toHaveBeenCalledTimes(1)

    await commands.browserTabCreate({ worktree: 'wt-1', url: 'https://confirmed-default.test/' })
    expect(launchCount).toBe(2)
    expect(pairedPageCreations).toHaveLength(2)

    await handle.stop()
  })

  it('uses a cold-start-aware command wait budget (>10s) while honoring caller abort and full timeout', async () => {
    vi.useFakeTimers()
    vi.spyOn(browserProviderModule, 'probeOrcadBrowserProvider').mockResolvedValue({
      available: true,
      kind: 'electron',
      executablePath: '/opt/Orca/orca-ide'
    })

    let finishStart!: (provider: browserProviderModule.OrcadBrowserProvider) => void
    const stop = vi.fn(async () => undefined)
    vi.spyOn(browserProviderModule, 'resolveOrcadBrowserProvider').mockImplementation(
      () =>
        new Promise((resolve) => {
          finishStart = resolve
        })
    )

    const handle = startOrcadBrowserProvider({
      userDataPath: '/tmp/unused-orcad-test',
      idleTimeoutMs: 5_000,
      environment: {}
    })
    await handle.ready

    const { host } = createPairedHost()
    const commands = createRuntimeBrowserCommands(host)

    // Caller abort cancels promptly without waiting for cold start.
    const abortController = new AbortController()
    const abortedCall = commands
      .browserEval({ expression: '1' }, abortController.signal)
      .catch((error: unknown) => error)
    const slowStartCall = commands.browserGoto({ url: 'https://cold-start.test/' })

    await vi.advanceTimersByTimeAsync(1_000)
    abortController.abort(new Error('caller aborted'))
    await expect(abortedCall).resolves.toMatchObject({ message: 'caller aborted' })

    // At 15s (past old 10s limit), slowStartCall must still be waiting, not failed.
    let settledEarly = false
    void slowStartCall.then(
      () => {
        settledEarly = true
      },
      () => {
        settledEarly = true
      }
    )
    await vi.advanceTimersByTimeAsync(14_000)
    expect(settledEarly).toBe(false)

    // Resolving at 20s succeeds cleanly.
    await vi.advanceTimersByTimeAsync(5_000)
    finishStart(fakeProvider(stop))
    await expect(slowStartCall).resolves.toEqual({ url: 'https://example.test/' })

    await handle.stop()
    expect(stop).toHaveBeenCalledTimes(1)
  })

  it('fails cleanly once the full cold-start wait budget (120s) expires', async () => {
    vi.useFakeTimers()
    vi.spyOn(browserProviderModule, 'probeOrcadBrowserProvider').mockResolvedValue({
      available: true,
      kind: 'electron',
      executablePath: '/opt/Orca/orca-ide'
    })
    vi.spyOn(browserProviderModule, 'resolveOrcadBrowserProvider').mockImplementation(
      ({ signal }) =>
        new Promise((resolve) => {
          signal?.addEventListener('abort', () => resolve(null), { once: true })
        })
    )

    const handle = startOrcadBrowserProvider({
      userDataPath: '/tmp/unused-orcad-test',
      environment: {}
    })
    await handle.ready

    const { host } = createPairedHost()
    const commands = createRuntimeBrowserCommands(host)
    const call = commands
      .browserGoto({ url: 'https://hang.test/' })
      .catch((error: unknown) => error)

    await vi.advanceTimersByTimeAsync(120_000)
    await expect(call).resolves.toMatchObject({ code: 'browser_unavailable' })

    await handle.stop()
  })

  it('counts getEngineDefaultProfileId lookup as active work so idle timer cannot stop provider mid-lookup', async () => {
    vi.useFakeTimers()
    vi.spyOn(browserProviderModule, 'probeOrcadBrowserProvider').mockResolvedValue({
      available: true,
      kind: 'electron',
      executablePath: '/opt/Orca/orca-ide'
    })

    let resolveProfileLookup: ((id: string | null) => void) | null = null
    const stop = vi.fn(async () => undefined)
    vi.spyOn(browserProviderModule, 'resolveOrcadBrowserProvider').mockResolvedValue(
      fakeProvider(stop, {
        supportsEngineCapability: () => true,
        getOpenPageCount: () => 0,
        getEngineDefaultProfileId: () =>
          new Promise((resolve) => {
            resolveProfileLookup = resolve
          })
      })
    )

    const handle = startOrcadBrowserProvider({
      userDataPath: '/tmp/unused-orcad-test',
      idleTimeoutMs: 2_000,
      environment: {}
    })
    await handle.ready

    const { host } = createPairedHost()
    const commands = createRuntimeBrowserCommands(host)

    // Wake sidecar and advance near idle deadline.
    await commands.browserGoto({ url: 'https://wake.test/' })
    await vi.advanceTimersByTimeAsync(1_500)
    expect(stop).not.toHaveBeenCalled()

    // Start tab creation that awaits getEngineDefaultProfileId near idle deadline.
    const createPromise = commands.browserTabCreate({
      worktree: 'wt-1',
      url: 'https://lookup-active.test/'
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(resolveProfileLookup).not.toBeNull()

    // Advancing well past the idle deadline while lookup is unresolved must NOT stop the provider.
    await vi.advanceTimersByTimeAsync(10_000)
    expect(stop).not.toHaveBeenCalled()

    // Finish lookup with non-default profile -> tab creates on engine without cold restart; then idle timer fires after 2s.
    resolveProfileLookup!('work')
    await expect(createPromise).resolves.toEqual({ browserPageId: 'engine-page-1' })

    await vi.advanceTimersByTimeAsync(1_999)
    expect(stop).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(stop).toHaveBeenCalledTimes(1)

    await handle.stop()
  })

  it('advertises Electron engine features while dormant before first start, retains eagerly recorded capabilities across idle shutdown, and hides them when off/chromium', async () => {
    vi.useFakeTimers()
    vi.spyOn(browserProviderModule, 'probeOrcadBrowserProvider').mockResolvedValue({
      available: true,
      kind: 'electron',
      executablePath: '/opt/Orca/orca-ide'
    })

    const clearGoogleCookies = vi.fn(async () => ({ cleared: true }))
    const stop = vi.fn(async () => undefined)
    // Simulate an installed Electron app that supports cookie clear + streaming + profile switch, but NOT find-in-page.
    const supportedSet = new Set<string>([
      BROWSER_GOOGLE_COOKIE_CLEAR_CAPABILITY,
      BROWSER_PROFILE_COOKIE_CLEAR_CAPABILITY,
      BROWSER_SCREENCAST_LOCAL_STREAM_RUNTIME_CAPABILITY,
      BROWSER_TAB_PROFILE_SWITCH_RUNTIME_CAPABILITY
    ])
    const resolveSpy = vi
      .spyOn(browserProviderModule, 'resolveOrcadBrowserProvider')
      .mockResolvedValue(
        fakeProvider(stop, {
          getOpenPageCount: () => 0,
          supportsEngineCapability: (cap) => supportedSet.has(cap),
          commands: {
            browserProfileClearGoogleCookies: clearGoogleCookies
          }
        })
      )

    const handle = startOrcadBrowserProvider({
      userDataPath: '/tmp/unused-orcad-test',
      idleTimeoutMs: 2_000,
      environment: {}
    })
    await handle.ready

    // Before first start, all 5 Electron engine capabilities are advertised without spawning the sidecar.
    for (const cap of [
      BROWSER_GOOGLE_COOKIE_CLEAR_CAPABILITY,
      BROWSER_PROFILE_COOKIE_CLEAR_CAPABILITY,
      BROWSER_SCREENCAST_LOCAL_STREAM_RUNTIME_CAPABILITY,
      BROWSER_FIND_IN_PAGE_RUNTIME_CAPABILITY,
      BROWSER_TAB_PROFILE_SWITCH_RUNTIME_CAPABILITY
    ]) {
      expect(runtimeBrowserCommandsFactorySupportsEngineCapability(cap)).toBe(true)
    }
    expect(resolveSpy).not.toHaveBeenCalled()

    // Invoking Google cookie clear while dormant wakes sidecar and succeeds.
    const { host } = createPairedHost()
    const commands = createRuntimeBrowserCommands(host)
    await expect(
      commands.browserProfileClearGoogleCookies({
        profileId: 'default',
        executorRuntimeId: 'local'
      })
    ).resolves.toEqual({ cleared: true })
    expect(resolveSpy).toHaveBeenCalledTimes(1)
    expect(clearGoogleCookies).toHaveBeenCalledTimes(1)

    // Without querying any capability while running, idle down -> eagerly cached truth survives shutdown.
    await vi.advanceTimersByTimeAsync(2_000)
    expect(stop).toHaveBeenCalledTimes(1)

    expect(
      runtimeBrowserCommandsFactorySupportsEngineCapability(BROWSER_GOOGLE_COOKIE_CLEAR_CAPABILITY)
    ).toBe(true)
    expect(
      runtimeBrowserCommandsFactorySupportsEngineCapability(BROWSER_PROFILE_COOKIE_CLEAR_CAPABILITY)
    ).toBe(true)
    expect(
      runtimeBrowserCommandsFactorySupportsEngineCapability(
        BROWSER_TAB_PROFILE_SWITCH_RUNTIME_CAPABILITY
      )
    ).toBe(true)
    expect(
      runtimeBrowserCommandsFactorySupportsEngineCapability(BROWSER_FIND_IN_PAGE_RUNTIME_CAPABILITY)
    ).toBe(false)

    await handle.stop()

    // External Chromium probe must NOT advertise Electron-only capabilities.
    vi.spyOn(browserProviderModule, 'probeOrcadBrowserProvider').mockResolvedValue({
      available: true,
      kind: 'chromium',
      executablePath: '/usr/bin/chromium'
    })
    const chromiumHandle = startOrcadBrowserProvider({
      userDataPath: '/tmp/unused-orcad-test',
      environment: {}
    })
    await chromiumHandle.ready
    expect(
      runtimeBrowserCommandsFactorySupportsEngineCapability(BROWSER_GOOGLE_COOKIE_CLEAR_CAPABILITY)
    ).toBe(false)
    expect(
      runtimeBrowserCommandsFactorySupportsEngineCapability(
        BROWSER_SCREENCAST_LOCAL_STREAM_RUNTIME_CAPABILITY
      )
    ).toBe(false)
    await chromiumHandle.stop()
  })

  it('refreshes dormant availability after a successful start following failed probe and ignores stale probe completions', async () => {
    vi.useFakeTimers()
    vi.spyOn(browserProviderModule, 'probeOrcadBrowserProvider').mockResolvedValue({
      available: false,
      kind: null,
      cause: { reason: 'unconfigured' }
    })

    const identitySnapshot: BrowserIdentityModeSnapshot = {
      state: 'valid',
      appliedMode: 'native',
      configuredMode: 'native',
      explicitSelection: false,
      restartRequired: false
    }
    const stop = vi.fn(async () => undefined)
    const resolveSpy = vi
      .spyOn(browserProviderModule, 'resolveOrcadBrowserProvider')
      .mockResolvedValue(
        fakeProvider(stop, {
          kind: 'electron',
          getOpenPageCount: () => 0,
          supportsEngineCapability: () => true,
          identity: () => ({
            get: vi.fn(async () => ({ identity: identitySnapshot })),
            set: vi.fn(async () => ({ ok: true as const, identity: identitySnapshot }))
          })
        })
      )

    const handle = startOrcadBrowserProvider({
      userDataPath: '/tmp/unused-orcad-test',
      idleTimeoutMs: 2_000,
      environment: {}
    })
    await handle.ready
    expect(runtimeBrowserCommandsFactoryIsAvailable()).toBe(false)

    // Browser becomes installed later; command launches it successfully.
    const { host } = createPairedHost()
    const commands = createRuntimeBrowserCommands(host)
    await expect(commands.browserGoto({ url: 'https://installed-later.test/' })).resolves.toEqual({
      url: 'https://example.test/'
    })
    expect(resolveSpy).toHaveBeenCalledTimes(1)

    // After idle shutdown, dormant availability and lazy identity remain preserved and tab list stays dormant.
    await vi.advanceTimersByTimeAsync(2_000)
    expect(stop).toHaveBeenCalledTimes(1)
    expect(runtimeBrowserCommandsFactoryIsAvailable()).toBe(true)
    expect(runtimeBrowserEngineIdentity()).not.toBeNull()
    await expect(commands.browserTabList({})).resolves.toEqual({ tabs: [] })
    expect(resolveSpy).toHaveBeenCalledTimes(1)
    await handle.stop()

    // Stale delayed failed probe completing AFTER a successful attach must NOT clobber availability.
    let resolveStaleProbe!: (result: browserProviderModule.OrcadBrowserProbeResult) => void
    vi.spyOn(browserProviderModule, 'probeOrcadBrowserProvider').mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveStaleProbe = resolve
        })
    )
    const staleStop = vi.fn(async () => undefined)
    vi.spyOn(browserProviderModule, 'resolveOrcadBrowserProvider').mockResolvedValue(
      fakeProvider(staleStop, {
        kind: 'electron',
        getOpenPageCount: () => 0,
        supportsEngineCapability: () => true
      })
    )

    const staleHandle = startOrcadBrowserProvider({
      userDataPath: '/tmp/unused-orcad-test',
      idleTimeoutMs: 2_000,
      environment: {}
    })
    // Do not await ready yet; trigger command while probe is delayed (past probe wait timeout -> starts provider).
    const staleCommands = createRuntimeBrowserCommands(createPairedHost().host)
    const wakePromise = staleCommands.browserGoto({ url: 'https://beat-probe.test/' })
    await vi.advanceTimersByTimeAsync(10_000)
    await expect(wakePromise).resolves.toEqual({ url: 'https://example.test/' })

    // Now the stale failed probe finally finishes — must NOT overwrite availability or cause.
    resolveStaleProbe({ available: false, kind: null, cause: { reason: 'unconfigured' } })
    await staleHandle.ready
    await vi.advanceTimersByTimeAsync(2_000)
    expect(staleStop).toHaveBeenCalledTimes(1)
    expect(runtimeBrowserCommandsFactoryIsAvailable()).toBe(true)
    expect(runtimeBrowserUnavailableCause()).not.toEqual({ reason: 'unconfigured' })
    await staleHandle.stop()
  })

  it('keeps fresh lazy identity recovery available after a transient failed start while blocking terminal/off/disposed states', async () => {
    vi.useFakeTimers()
    vi.spyOn(browserProviderModule, 'probeOrcadBrowserProvider').mockResolvedValue({
      available: true,
      kind: 'electron',
      executablePath: '/opt/Orca/orca-ide'
    })

    const identitySnapshot: BrowserIdentityModeSnapshot = {
      state: 'valid',
      appliedMode: 'native',
      configuredMode: 'native',
      explicitSelection: false,
      restartRequired: false
    }
    const identityGet = vi.fn(async () => ({ identity: identitySnapshot }))
    let launchCount = 0
    const stops: ReturnType<typeof vi.fn>[] = []

    vi.spyOn(browserProviderModule, 'resolveOrcadBrowserProvider').mockImplementation(async () => {
      launchCount += 1
      if (launchCount === 2) {
        // Transient start failure right after idle shutdown.
        return null
      }
      const stop = vi.fn(async () => undefined)
      stops.push(stop)
      return fakeProvider(stop, {
        kind: 'electron',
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

    // 1. Start once, then let idle shutdown stop the sidecar.
    await expect(runtimeBrowserEngineIdentity()!.get()).resolves.toEqual({
      identity: identitySnapshot
    })
    await vi.advanceTimersByTimeAsync(2_000)
    expect(stops[0]).toHaveBeenCalledTimes(1)

    // 2. Fresh identity lookup triggers transient start failure.
    await expect(runtimeBrowserEngineIdentity()!.get()).rejects.toMatchObject({
      code: 'browser_unavailable'
    })
    expect(launchCount).toBe(2)

    // 3. Advance past retry cooldown: a FRESH runtimeBrowserEngineIdentity() lookup (like hostIdentity()) must recover.
    await vi.advanceTimersByTimeAsync(30_000)
    const freshIdentity = runtimeBrowserEngineIdentity()
    expect(freshIdentity).not.toBeNull()
    await expect(freshIdentity!.get()).resolves.toEqual({ identity: identitySnapshot })
    expect(launchCount).toBe(3)
    expect(identityGet).toHaveBeenCalledTimes(2)

    // 4. Disposed state returns null from fresh identity lookups.
    await handle.stop()
    expect(runtimeBrowserEngineIdentity()).toBeNull()

    // 5. Cleanup-failed (non-retryable) state permanently returns null.
    const cleanupError = new browserProviderModule.OrcadBrowserCleanupError(
      [new Error('start failed'), new Error('stop failed')],
      'orcad_browser_cleanup_failed'
    )
    vi.spyOn(browserProviderModule, 'resolveOrcadBrowserProvider').mockRejectedValue(cleanupError)
    const brokenHandle = startOrcadBrowserProvider({
      userDataPath: '/tmp/unused-orcad-test',
      idleTimeoutMs: 2_000,
      environment: {}
    })
    await brokenHandle.ready
    await expect(runtimeBrowserEngineIdentity()!.get()).rejects.toMatchObject({
      code: 'browser_unavailable'
    })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(runtimeBrowserEngineIdentity()).toBeNull()
    await expect(brokenHandle.stop()).rejects.toBe(cleanupError)
  })

  it('prevents stale browserProfileList replies from overwriting newer browserProfileSetDefault or browserProfileDelete mutations', async () => {
    vi.useFakeTimers()
    vi.spyOn(browserProviderModule, 'probeOrcadBrowserProvider').mockResolvedValue({
      available: true,
      kind: 'electron',
      executablePath: '/opt/Orca/orca-ide'
    })

    let resolveStaleList!: (value: { profiles: []; defaultProfileId: string | null }) => void
    let resolveDeleteList!: (value: { profiles: []; defaultProfileId: string | null }) => void
    let listCalls = 0
    let engineDefaultProfile: string | null = null
    let launchCount = 0
    const engineCreates: unknown[] = []
    const stops: ReturnType<typeof vi.fn>[] = []

    vi.spyOn(browserProviderModule, 'resolveOrcadBrowserProvider').mockImplementation(async () => {
      launchCount += 1
      const stop = vi.fn(async () => undefined)
      stops.push(stop)
      return fakeProvider(stop, {
        supportsEngineCapability: () => true,
        getOpenPageCount: () => 0,
        getEngineDefaultProfileId: async () => engineDefaultProfile,
        commands: {
          browserProfileList: () => {
            listCalls += 1
            if (listCalls === 1) {
              return new Promise((resolve) => {
                resolveStaleList = resolve
              })
            }
            return new Promise((resolve) => {
              resolveDeleteList = resolve
            })
          },
          browserProfileSetDefault: async (params: unknown) => {
            const id =
              typeof params === 'object' && params !== null && 'profileId' in params
                ? String(params.profileId)
                : null
            engineDefaultProfile = id === 'default' ? null : id
            return { defaultProfileId: engineDefaultProfile }
          },
          browserProfileDelete: async () => {
            engineDefaultProfile = 'work-after-delete'
            return { deleted: true }
          },
          browserTabCreate: async (params: unknown) => {
            engineCreates.push(params)
            return { browserPageId: `engine-page-${engineCreates.length}` }
          }
        }
      })
    })

    const handle = startOrcadBrowserProvider({
      userDataPath: '/tmp/unused-orcad-test',
      idleTimeoutMs: 2_000,
      environment: {}
    })
    await handle.ready

    const { host, pairedPageCreations } = createPairedHost()
    const commands = createRuntimeBrowserCommands(host)

    // Wake sidecar first, then start deferred browserProfileList before setDefault('work').
    await commands.browserGoto({ url: 'https://wake.test/' })
    const staleListPromise = commands.browserProfileList()
    await commands.browserProfileSetDefault({ profileId: 'work' })

    // Now the older browserProfileList resolves with null (Default) — must NOT overwrite 'work'.
    resolveStaleList({ profiles: [], defaultProfileId: null })
    await staleListPromise

    // Idle shutdown -> omitted profile create MUST wake engine ('work'), NOT bypass to paired desktop.
    await vi.advanceTimersByTimeAsync(2_000)
    expect(stops[0]).toHaveBeenCalledTimes(1)
    await expect(
      commands.browserTabCreate({ worktree: 'wt-1', url: 'https://after-stale-list.test/' })
    ).resolves.toEqual({ browserPageId: 'engine-page-1' })
    expect(launchCount).toBe(2)
    expect(pairedPageCreations).toHaveLength(0)

    // Second race: browserProfileDelete clears known default; an older browserProfileList cannot resurrect confirmed Default.
    const staleDeleteListPromise = commands.browserProfileList()
    await commands.browserProfileDelete({ profileId: 'work' })
    resolveDeleteList({ profiles: [], defaultProfileId: null })
    await staleDeleteListPromise

    await vi.advanceTimersByTimeAsync(2_000)
    expect(stops[1]).toHaveBeenCalledTimes(1)
    await expect(
      commands.browserTabCreate({ worktree: 'wt-1', url: 'https://after-delete.test/' })
    ).resolves.toEqual({ browserPageId: 'engine-page-2' })
    expect(launchCount).toBe(3)
    expect(pairedPageCreations).toHaveLength(0)

    await handle.stop()
  })

  it('tracks session.done on screencast results so active streams block idle shutdown until settled', async () => {
    vi.useFakeTimers()
    vi.spyOn(browserProviderModule, 'probeOrcadBrowserProvider').mockResolvedValue({
      available: true,
      kind: 'electron',
      executablePath: '/opt/Orca/orca-ide'
    })

    let finishStream!: () => void
    const streamDone = new Promise<void>((resolve) => {
      finishStream = resolve
    })
    const stop = vi.fn(async () => undefined)
    vi.spyOn(browserProviderModule, 'resolveOrcadBrowserProvider').mockResolvedValue(
      fakeProvider(stop, {
        supportsEngineCapability: () => true,
        getOpenPageCount: () => 0,
        commands: {
          browserScreencast: async () => ({
            subscriptionId: 'sub-1',
            ready: { subscriptionId: 'sub-1' },
            flushPendingFrame: () => {},
            startViewerEvents: () => {},
            session: { done: streamDone, stop: () => {}, updateViewport: async () => {} }
          })
        }
      })
    )

    const handle = startOrcadBrowserProvider({
      userDataPath: '/tmp/unused-orcad-test',
      idleTimeoutMs: 2_000,
      environment: {}
    })
    await handle.ready

    const { host } = createPairedHost()
    const commands = createRuntimeBrowserCommands(host)

    await commands.browserScreencast({ page: 'p1', format: 'jpeg' }, { sendBinary: () => true })

    // Active screencast session.done blocks idle shutdown even when openPageCount is 0.
    await vi.advanceTimersByTimeAsync(10_000)
    expect(stop).not.toHaveBeenCalled()

    // Once session.done settles, idle shutdown runs after idleTimeoutMs.
    finishStream()
    await vi.advanceTimersByTimeAsync(1_999)
    expect(stop).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(stop).toHaveBeenCalledTimes(1)

    await handle.stop()
  })

  it('does not cache false capabilities or identity from an install-parked provider while still caching null identity from an available provider', async () => {
    vi.useFakeTimers()
    vi.spyOn(browserProviderModule, 'probeOrcadBrowserProvider').mockResolvedValue({
      available: true,
      kind: 'electron',
      executablePath: '/opt/Orca/orca-ide'
    })

    const identitySnapshot: BrowserIdentityModeSnapshot = {
      state: 'valid',
      appliedMode: 'native',
      configuredMode: 'native',
      explicitSelection: false,
      restartRequired: false
    }
    const identityGet = vi.fn(async () => ({ identity: identitySnapshot }))
    let parkedAvailable = false
    let launchCount = 0
    const stops: ReturnType<typeof vi.fn>[] = []

    vi.spyOn(browserProviderModule, 'resolveOrcadBrowserProvider').mockImplementation(async () => {
      launchCount += 1
      const stop = vi.fn(async () => undefined)
      stops.push(stop)
      const isLive = launchCount === 1 ? () => parkedAvailable : () => true
      return fakeProvider(stop, {
        kind: 'electron',
        isAvailable: isLive,
        getOpenPageCount: () => 0,
        supportsEngineCapability: () => isLive(),
        identity: () =>
          isLive()
            ? {
                get: identityGet,
                set: vi.fn(async () => ({ ok: true as const, identity: identitySnapshot }))
              }
            : null
      })
    })

    const handle = startOrcadBrowserProvider({
      userDataPath: '/tmp/unused-orcad-test',
      idleTimeoutMs: 2_000,
      environment: {}
    })
    await handle.ready

    // Trigger attach while provider is install-parked (isAvailable() === false), then unpark and idle-stop without live capability/identity reads.
    const commands = createRuntimeBrowserCommands(createPairedHost().host)
    await expect(commands.browserGoto({ url: 'https://parked.test/' })).rejects.toMatchObject({
      code: 'browser_unavailable'
    })
    expect(launchCount).toBe(1)

    parkedAvailable = true
    await vi.advanceTimersByTimeAsync(2_000)
    expect(stops[0]).toHaveBeenCalledTimes(1)

    expect(
      runtimeBrowserCommandsFactorySupportsEngineCapability(BROWSER_GOOGLE_COOKIE_CLEAR_CAPABILITY)
    ).toBe(true)
    const lazyIdentity = runtimeBrowserEngineIdentity()
    expect(lazyIdentity).not.toBeNull()
    await expect(lazyIdentity!.get()).resolves.toEqual({ identity: identitySnapshot })
    expect(launchCount).toBe(2)
    await handle.stop()

    // Contrast: an available-at-attach provider returning identity() === null still caches unsupported identity.
    const noIdStop = vi.fn(async () => undefined)
    vi.spyOn(browserProviderModule, 'resolveOrcadBrowserProvider').mockResolvedValue(
      fakeProvider(noIdStop, {
        kind: 'electron',
        isAvailable: () => true,
        getOpenPageCount: () => 0,
        identity: () => null
      })
    )
    const noIdHandle = startOrcadBrowserProvider({
      userDataPath: '/tmp/unused-orcad-test',
      idleTimeoutMs: 2_000,
      environment: {}
    })
    await noIdHandle.ready
    await createRuntimeBrowserCommands(createPairedHost().host).browserGoto({
      url: 'https://no-id.test/'
    })
    await vi.advanceTimersByTimeAsync(2_000)
    expect(noIdStop).toHaveBeenCalledTimes(1)
    expect(runtimeBrowserEngineIdentity()).toBeNull()
    await noIdHandle.stop()
  })

  it('keeps waiting for startup when an unrelated slow initial probe completes while honoring caller abort', async () => {
    vi.useFakeTimers()
    let finishProbe!: (result: browserProviderModule.OrcadBrowserProbeResult) => void
    vi.spyOn(browserProviderModule, 'probeOrcadBrowserProvider').mockImplementation(
      () =>
        new Promise((resolve) => {
          finishProbe = resolve
        })
    )
    let finishStart!: (provider: browserProviderModule.OrcadBrowserProvider) => void
    const stop = vi.fn(async () => undefined)
    vi.spyOn(browserProviderModule, 'resolveOrcadBrowserProvider').mockImplementation(
      () =>
        new Promise((resolve) => {
          finishStart = resolve
        })
    )

    const handle = startOrcadBrowserProvider({
      userDataPath: '/tmp/unused-orcad-test',
      idleTimeoutMs: 5_000,
      environment: {}
    })
    const commands = createRuntimeBrowserCommands(createPairedHost().host)

    // Probe exceeds the 10s wait -> command proceeds into beginStart() and waits on startPromise.
    const mainCall = commands.browserGoto({ url: 'https://slow-probe.test/' })
    let settledEarly = false
    void mainCall.then(
      () => {
        settledEarly = true
      },
      () => {
        settledEarly = true
      }
    )
    await vi.advanceTimersByTimeAsync(10_000)

    // Second caller with AbortSignal cancels promptly while startup continues.
    const abortController = new AbortController()
    const abortedCall = commands
      .browserEval({ expression: '1' }, abortController.signal)
      .catch((error: unknown) => error)
    abortController.abort(new Error('caller cancelled'))
    await expect(abortedCall).resolves.toMatchObject({ message: 'caller cancelled' })

    // Unrelated slow probe completes while startProvider is still pending -> mainCall must NOT settle early.
    finishProbe({ available: true, kind: 'electron', executablePath: '/opt/Orca/orca-ide' })
    await handle.ready
    await vi.advanceTimersByTimeAsync(0)
    expect(settledEarly).toBe(false)

    // Resolving startup afterward completes mainCall cleanly.
    finishStart(fakeProvider(stop))
    await expect(mainCall).resolves.toEqual({ url: 'https://example.test/' })
    await handle.stop()
    expect(stop).toHaveBeenCalledTimes(1)
  })
})

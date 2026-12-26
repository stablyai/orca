import { EventEmitter } from 'node:events'
import { autoUpdater as nativeUpdater } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as PostHogTransport from './posthog-transport'
import { createGlobalSettingsFixture } from '../../shared/settings/global-settings-test-fixture'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import { appUpdateOutcomeSchema } from '../../shared/telemetry/schemas/telemetry-updater-event-schemas'
import type { Store } from '../persistence/loading-store/store'
import { ReleaseFeedPreflightError } from '../updater/lifecycle/updater-state'
import type { LinuxPackageRecoveryUnavailableReason } from '../updater/linux-package/linux-package-update-recovery'
import {
  classifyUpdaterCheckFailure,
  classifyUpdaterDownloadFailure,
  classifyUpdaterInstallFailure,
  mapLinuxPackageRecoveryUnavailableReason,
  trackUpdaterOutcome
} from './updater-telemetry'

const { captureMock, shutdownMock, mainHttpFetchMock, netRequestMock, wslHoldMock } = vi.hoisted(
  () => {
    Reflect.set(globalThis, 'ORCA_BUILD_IDENTITY', 'stable')
    Reflect.set(globalThis, 'ORCA_POSTHOG_WRITE_KEY', 'phc_test_key')
    return {
      captureMock: vi.fn<(msg: { event: string; properties: Record<string, unknown> }) => void>(),
      shutdownMock: vi.fn(() => Promise.resolve()),
      mainHttpFetchMock: vi.fn(),
      netRequestMock: vi.fn(),
      wslHoldMock: vi.fn<() => { lifecycleEvent: string; message: string } | null>(() => null)
    }
  }
)

vi.mock('electron', async () => {
  const { EventEmitter: EE } = await import('node:events')
  return {
    app: Object.assign(new EE(), {
      getVersion: () => '1.4.320',
      isPackaged: true,
      quit: vi.fn()
    }),
    autoUpdater: new EE(),
    net: { request: netRequestMock },
    powerMonitor: new EE()
  }
})

vi.mock('../network/http-client', () => ({
  getMainHttpClient: () => ({ fetch: mainHttpFetchMock, proxySession: () => null })
}))

vi.mock('../updater/lifecycle/updater-wsl-move-install-hold', () => ({
  wslMoveInstallHold: () => wslHoldMock()
}))

vi.mock('../updater/mac-install/shipit-leftover-recovery', () => ({
  prepareThisProcessShipItStaging: () => null
}))

vi.mock('../updater/lifecycle/electron-updater-proxy-session', () => ({
  prepareElectronUpdaterProxySession: () => {}
}))

vi.mock('../../shared/app-lifecycle/app-environment', () => ({
  getAppEnvironment: () => ({ getVersion: () => '1.4.320', isPackaged: () => true }),
  hasAppEnvironment: () => true
}))

vi.mock('./posthog-transport', async (importOriginal) => {
  const actual = await importOriginal<typeof PostHogTransport>()
  return {
    ...actual,
    loadPostHogSdk: () => Promise.resolve(),
    isPostHogSdkLoaded: () => true,
    createPostHogClient: () => ({
      optedOut: false,
      capture: captureMock,
      on: () => {},
      flush: () => Promise.resolve(),
      optIn: () => Promise.resolve(),
      optOut: () => Promise.resolve(),
      shutdown: shutdownMock
    }),
    observeTeamPolicyConsentSync: () => () => {}
  }
})

const ORIGINAL_PLATFORM = process.platform

function makeFakeStore(optedIn: boolean): Store {
  const settings: GlobalSettings = createGlobalSettingsFixture({
    telemetry: {
      optedIn,
      installId: 'install-updater-telemetry-test',
      existedBeforeTelemetryRelease: false
    }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub implements only the Store methods read by telemetry
  return {
    getSettings: () => settings,
    updateSettings: () => {},
    getActivityBarPosition: () => 'top'
  } as unknown as Store
}

function capturedOutcomes() {
  return captureMock.mock.calls
    .map(([msg]) => msg)
    .filter((m) => m.event === 'app_update_outcome')
    .map((m) => m.properties)
}

beforeEach(() => {
  captureMock.mockReset()
  shutdownMock.mockClear()
  mainHttpFetchMock.mockReset()
  netRequestMock.mockReset()
  wslHoldMock.mockReturnValue(null)
  nativeUpdater.removeAllListeners()
  for (const envVar of [
    'DO_NOT_TRACK',
    'ORCA_TELEMETRY_DISABLED',
    'CI',
    'GITHUB_ACTIONS',
    'GITLAB_CI',
    'CIRCLECI',
    'TRAVIS',
    'BUILDKITE',
    'JENKINS_URL',
    'TEAMCITY_VERSION'
  ]) {
    vi.stubEnv(envVar, '')
  }
})

afterEach(async () => {
  vi.useRealTimers()
  const { shutdownTelemetry } = await import('./client')
  await shutdownTelemetry()
  Object.defineProperty(process, 'platform', { value: ORIGINAL_PLATFORM })
  vi.unstubAllEnvs()
})

describe('updater-telemetry classifiers and schema', () => {
  it('classifies real preflight readiness results without mislabeling outages as manifest_invalid', async () => {
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    const { resolveDefaultReleaseFeed } =
      await import('../updater/releases/resolve-default-release-feed')
    const atomFeed = `<feed><entry><link href="https://github.com/stablyai/orca/releases/tag/v1.4.321"/><updated>${new Date().toISOString()}</updated></entry></feed>`
    const validManifest =
      'version: 1.4.321\nfiles:\n  - url: orca-mac.zip\n    sha512: deadbeef\npath: orca-mac.zip\n'

    // Valid manifest + 407 proxy response on asset HEAD -> proxy_auth (not manifest_invalid).
    mainHttpFetchMock.mockImplementation(async (url: string) =>
      url.endsWith('.atom')
        ? new Response(atomFeed, { status: 200 })
        : new Response(validManifest, { status: 200 })
    )
    netRequestMock.mockImplementation(() => {
      const req = Object.assign(new EventEmitter(), {
        abort: vi.fn(),
        end: () => queueMicrotask(() => req.emit('response', { statusCode: 407 }))
      })
      return req
    })
    await expect(
      resolveDefaultReleaseFeed({
        currentVersion: '1.4.320',
        team: undefined,
        includePrerelease: false,
        memberChannel: null,
        ignoreDelay: true,
        getUpdateDelayDays: null
      })
    ).rejects.toSatisfy(
      (err: unknown) => classifyUpdaterCheckFailure(undefined, err) === 'proxy_auth'
    )

    // Malformed YAML manifest -> manifest_invalid.
    mainHttpFetchMock.mockImplementation(async (url: string) =>
      url.endsWith('.atom')
        ? new Response(atomFeed, { status: 200 })
        : new Response('version: [broken', { status: 200 })
    )
    await expect(
      resolveDefaultReleaseFeed({
        currentVersion: '1.4.320',
        team: undefined,
        includePrerelease: false,
        memberChannel: null,
        ignoreDelay: true,
        getUpdateDelayDays: null
      })
    ).rejects.toSatisfy(
      (err: unknown) => classifyUpdaterCheckFailure(undefined, err) === 'manifest_invalid'
    )

    // Plain manifest-unavailable without a specific cause defaults to release_unavailable.
    expect(
      classifyUpdaterCheckFailure(
        undefined,
        new ReleaseFeedPreflightError(
          'manifest-unavailable',
          'default',
          'Unable to find latest version on GitHub'
        )
      )
    ).toBe('release_unavailable')
  })

  it('classifies check, download, install, and Windows Authenticode signature failures distinctly', () => {
    expect(
      classifyUpdaterCheckFailure(undefined, { coded: { messageCode: 'teamUpdatePolicy' } })
    ).toBe('team_policy')
    expect(
      classifyUpdaterCheckFailure(undefined, { coded: { messageCode: 'rateLimitedSoon' } })
    ).toBe('rate_limited')
    expect(classifyUpdaterCheckFailure('net::ERR_PROXY_AUTH_REQUESTED (407)')).toBe('proxy_auth')
    expect(
      classifyUpdaterCheckFailure(
        undefined,
        Object.assign(new Error('socket timeout'), { code: 'ETIMEDOUT' })
      )
    ).toBe('timeout')
    expect(classifyUpdaterCheckFailure('net::ERR_INTERNET_DISCONNECTED')).toBe(
      'network_unreachable'
    )
    expect(classifyUpdaterCheckFailure('HTTP 503 Service Unavailable')).toBe('http_status')
    expect(classifyUpdaterCheckFailure('/home/alice/secret unexpected crash')).toBe(
      'unclassified_check_error'
    )

    // Windows Authenticode predicates apply during BOTH download and install, distinguishing blocked vs mismatch.
    expect(
      classifyUpdaterDownloadFailure('Get-AuthenticodeSignature timed out while checking installer')
    ).toBe('signature_check_blocked')
    expect(classifyUpdaterDownloadFailure('Installer is not signed by the application owner')).toBe(
      'signature_mismatch'
    )
    expect(
      classifyUpdaterInstallFailure(new Error('Get-AuthenticodeSignature could not run'))
    ).toBe('signature_check_blocked')
    expect(
      classifyUpdaterInstallFailure(new Error('Installer is not signed by the application owner'))
    ).toBe('signature_mismatch')

    expect(classifyUpdaterDownloadFailure('sha512 checksum mismatch for /tmp/orca.AppImage')).toBe(
      'checksum_mismatch'
    )
    expect(
      classifyUpdaterDownloadFailure(
        undefined,
        Object.assign(new Error('write failed'), { code: 'ENOSPC' })
      )
    ).toBe('disk_space')
    expect(
      classifyUpdaterDownloadFailure(
        undefined,
        Object.assign(new Error('reset'), { code: 'ECONNRESET' })
      )
    ).toBe('network_interrupted')
    expect(classifyUpdaterDownloadFailure('arbitrary failure')).toBe('unclassified_download_error')

    expect(
      classifyUpdaterInstallFailure(
        Object.assign(new Error('spawn EACCES on noexec mount'), { code: 'EACCES' })
      )
    ).toBe('noexec_or_permission')
    expect(classifyUpdaterInstallFailure(new Error('unknown native error'))).toBe(
      'unclassified_install_error'
    )

    const recoveryReasons: LinuxPackageRecoveryUnavailableReason[] = [
      'missing',
      'not-regular',
      'hash-mismatch',
      'read-failed',
      'no-sudo',
      'no-package-manager',
      'invalid-package-path'
    ]
    for (const reason of recoveryReasons) {
      const mapped = mapLinuxPackageRecoveryUnavailableReason(reason)
      expect(
        appUpdateOutcomeSchema.safeParse({ outcome: 'recovery_unavailable', reason: mapped })
          .success
      ).toBe(true)
    }
  })

  it('rejects free-text fields, "other" reason, and removed "quit" trigger via strict Zod validation', () => {
    expect(
      appUpdateOutcomeSchema.safeParse({ outcome: 'check_failed', reason: 'other' }).success
    ).toBe(false)
    expect(
      appUpdateOutcomeSchema.safeParse({ outcome: 'install_started', trigger: 'quit' }).success
    ).toBe(false)
    expect(
      appUpdateOutcomeSchema.safeParse({
        outcome: 'download_failed',
        reason: 'disk_space',
        message: '/home/alice'
      }).success
    ).toBe(false)
  })
})

describe('trackUpdaterOutcome consent, dedupe, and single-owner attempt lifecycles', () => {
  it('emits nothing when telemetry is opted out and deduplicates check_failed once per reason per session', async () => {
    Object.defineProperty(process, 'platform', { value: 'linux' })
    const { initTelemetry, shutdownTelemetry } = await import('./client')
    initTelemetry(makeFakeStore(false), (start) => start())
    trackUpdaterOutcome({
      outcome: 'check_failed',
      reason: 'network_unreachable',
      userInitiated: true
    })
    expect(captureMock).not.toHaveBeenCalled()

    await shutdownTelemetry()
    initTelemetry(makeFakeStore(true), (start) => start())
    trackUpdaterOutcome({
      outcome: 'check_failed',
      reason: 'network_unreachable',
      packageType: 'deb',
      userInitiated: false
    })
    trackUpdaterOutcome({
      outcome: 'check_failed',
      reason: 'network_unreachable',
      packageType: 'deb',
      userInitiated: true
    })
    trackUpdaterOutcome({
      outcome: 'check_failed',
      reason: 'timeout',
      packageType: 'deb',
      userInitiated: false
    })
    trackUpdaterOutcome({
      outcome: 'download_failed',
      reason: 'disk_space',
      packageType: 'non-root',
      userInitiated: true
    })
    trackUpdaterOutcome({
      outcome: 'download_failed',
      reason: 'disk_space',
      packageType: 'non-root',
      userInitiated: true
    })
    await shutdownTelemetry()

    const outcomes = capturedOutcomes()
    expect(outcomes.map((p) => [p.outcome, p.reason])).toEqual([
      ['check_failed', 'network_unreachable'],
      ['check_failed', 'timeout'],
      ['download_failed', 'disk_space'],
      ['download_failed', 'disk_space']
    ])
    expect(outcomes[0].package_type).toBe('deb')
    expect(outcomes[0].repo_configured).toBe(false)
    expect(outcomes[2].package_type).toBe('appimage')
    expect('repo_configured' in outcomes[2]).toBe(false)
  })

  it('gives each download attempt one terminal owner across event-only, event+rejection, timeout+completion, and policy downloads', async () => {
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    vi.useFakeTimers({ now: 0 })
    const { initTelemetry, shutdownTelemetry } = await import('./client')
    const { createUpdaterCollaborators } = await import('../updater/updater-collaborators')
    const { createUpdaterHandlerContext } = await import('../updater/updater-handler-context')
    const { registerAutoUpdaterHandlers } = await import('../updater/updater-events')

    initTelemetry(makeFakeStore(true), (start) => start())
    const jsUpdater = Object.assign(new EventEmitter(), {
      setFeedURL: () => {},
      downloadUpdate: vi.fn<() => Promise<unknown>>(async () => []),
      quitAndInstall: vi.fn()
    })
    const c = createUpdaterCollaborators()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal EventEmitter test double for electron-updater
    const stubUpdater = jsUpdater as unknown as ReturnType<typeof c.feed.autoUpdater>
    vi.spyOn(c.feed, 'autoUpdater').mockReturnValue(stubUpdater)
    registerAutoUpdaterHandlers(createUpdaterHandlerContext(stubUpdater, c))

    // 1. Event-only macOS error after downloadUpdate() resolves while waiting on Squirrel.
    c.available.offer('1.5.0')
    c.status.send({ state: 'available', version: '1.5.0', changelog: null })
    c.downloads.download(false)
    await vi.advanceTimersByTimeAsync(0)
    jsUpdater.emit('error', Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }))
    expect(capturedOutcomes().map((p) => [p.outcome, p.reason, p.user_initiated])).toEqual([
      ['download_failed', 'network_interrupted', true]
    ])

    // 2. Event + promise rejection must NOT double-emit download_failed.
    captureMock.mockClear()
    jsUpdater.downloadUpdate.mockImplementationOnce(async () => {
      const err = new Error('sha512 checksum mismatch')
      jsUpdater.emit('error', err)
      throw err
    })
    c.available.offer('1.5.1')
    c.status.send({ state: 'available', version: '1.5.1', changelog: null })
    c.downloads.download(false)
    await vi.advanceTimersByTimeAsync(0)
    expect(capturedOutcomes().map((p) => [p.outcome, p.reason])).toEqual([
      ['download_failed', 'checksum_mismatch']
    ])

    // 3. MacStagingWatch timeout followed by Squirrel completion emits one staging_timeout and no duplicate.
    captureMock.mockClear()
    c.available.offer('1.5.2')
    c.status.send({ state: 'available', version: '1.5.2', changelog: null })
    c.downloads.download(false)
    await vi.advanceTimersByTimeAsync(0)
    jsUpdater.emit('update-downloaded', { version: '1.5.2' })
    await vi.advanceTimersByTimeAsync(120_000)
    nativeUpdater.emit('update-downloaded')
    await vi.advanceTimersByTimeAsync(0)
    expect(capturedOutcomes().map((p) => [p.outcome, p.reason])).toEqual([
      ['download_failed', 'staging_timeout']
    ])

    // 4. Policy-required background download reports user_initiated: false (not true).
    captureMock.mockClear()
    vi.spyOn(c.teamRules, 'requires').mockReturnValue(true)
    jsUpdater.downloadUpdate.mockRejectedValueOnce(new Error('HTTP 503 Service Unavailable'))
    c.available.offer('1.5.3')
    c.downloads.publishOffer(
      { state: 'available', version: '1.5.3', changelog: null },
      { eligible: true, backgroundCheck: true }
    )
    await vi.advanceTimersByTimeAsync(0)
    expect(capturedOutcomes().map((p) => [p.outcome, p.reason, p.user_initiated])).toEqual([
      ['download_failed', 'http_status', false]
    ])

    // 5. Replayed same-version Linux manual card completion emits manual_handoff only once.
    captureMock.mockClear()
    const manualStatus = {
      state: 'error' as const,
      message: 'Install manually',
      recovery: {
        kind: 'linux-package-install' as const,
        packageType: 'deb' as const,
        reason: 'manual-install-required' as const,
        version: '1.5.4'
      }
    }
    c.downloads.publishProgress(manualStatus)
    c.downloads.publishProgress(manualStatus)
    expect(capturedOutcomes().map((p) => [p.outcome, p.reason])).toEqual([
      ['manual_handoff', 'downloaded_manual_card']
    ])

    await shutdownTelemetry()
  })

  it('distinguishes slow deferred Squirrel handoff from failure and records unsupervised, WSL-hold, and pinned failures', async () => {
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    vi.useFakeTimers({ now: 0 })
    const { initTelemetry, shutdownTelemetry } = await import('./client')
    const { createUpdaterCollaborators } = await import('../updater/updater-collaborators')

    initTelemetry(makeFakeStore(true), (start) => start())
    await vi.advanceTimersByTimeAsync(0)
    const c = createUpdaterCollaborators()

    // 1. Slow live deferred Squirrel handoff followed by completion emits ONLY install_started.
    c.requiredRestart.beginInstallAttempt('remote')
    c.requiredRestart.sendInstallFailure(
      { state: 'error', message: 'macOS has not finished preparing the update.', retryable: false },
      false
    )
    expect(capturedOutcomes()).toEqual([])
    c.requiredRestart.settleInstallOutcome('install_started')
    expect(capturedOutcomes().map((p) => [p.outcome, p.trigger])).toEqual([
      ['install_started', 'remote']
    ])

    // 2. Unsupervised serve rejection at InstallRequests.request records install_failed.
    captureMock.mockClear()
    vi.spyOn(c.settings, 'installMode', 'get').mockReturnValue('unsupported-headless-serve')
    c.available.offer('1.5.5')
    c.status.send({ state: 'downloaded', version: '1.5.5' })
    expect(c.installs.request('manual')).toEqual({ accepted: false, reason: 'unsupported-install' })
    expect(capturedOutcomes().map((p) => [p.outcome, p.reason, p.trigger])).toEqual([
      ['install_failed', 'serve_not_supervised', 'manual']
    ])

    // 3. WSL move install hold records install_failed (busy).
    captureMock.mockClear()
    vi.spyOn(c.settings, 'installMode', 'get').mockReturnValue('interactive')
    wslHoldMock.mockReturnValue({
      lifecycleEvent: 'quit_and_install_held_for_wsl_move',
      message: 'WSL move running'
    })
    c.requiredRestart.beginInstallAttempt('manual')
    expect(c.preparation.canProceed('1.5.5', 'manual')).toBe(false)
    expect(capturedOutcomes().map((p) => [p.outcome, p.reason, p.trigger])).toEqual([
      ['install_failed', 'busy', 'manual']
    ])

    // 4. Pinned check failure in UpdateCheckFailures.report records check_failed.
    captureMock.mockClear()
    c.feed.usePinnedBuild('release')
    await c.failures.report('HTTP 502 Bad Gateway', true, 'promise')
    expect(capturedOutcomes().map((p) => [p.outcome, p.reason, p.user_initiated])).toEqual([
      ['check_failed', 'http_status', true]
    ])

    await shutdownTelemetry()
  })
})

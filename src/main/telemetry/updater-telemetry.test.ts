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

const { captureMock, shutdownMock } = vi.hoisted(() => {
  const g = globalThis as {
    ORCA_BUILD_IDENTITY?: 'stable' | 'rc' | null
    ORCA_POSTHOG_WRITE_KEY?: string | null
  }
  g.ORCA_BUILD_IDENTITY = 'stable'
  g.ORCA_POSTHOG_WRITE_KEY = 'phc_test_key'
  return {
    captureMock: vi.fn(),
    shutdownMock: vi.fn(() => Promise.resolve())
  }
})

vi.mock('electron', () => ({
  app: { getVersion: () => '1.4.320', isPackaged: false }
}))

vi.mock('../../shared/app-lifecycle/app-environment', () => ({
  getAppEnvironment: () => ({ getVersion: () => '1.4.320' }),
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
  return {
    getSettings: () => settings,
    updateSettings: () => {},
    getActivityBarPosition: () => 'top'
  } as unknown as Store
}

beforeEach(() => {
  captureMock.mockReset()
  shutdownMock.mockClear()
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
  const { shutdownTelemetry } = await import('./client')
  await shutdownTelemetry()
  Object.defineProperty(process, 'platform', { value: ORIGINAL_PLATFORM })
  vi.unstubAllEnvs()
})

describe('updater-telemetry classifiers and schema', () => {
  it('classifies check failures into closed reasons without ever returning other', () => {
    expect(
      classifyUpdaterCheckFailure({
        sourceError: new ReleaseFeedPreflightError('release-not-ready', 'default', 'not ready')
      })
    ).toBe('release_not_ready')
    expect(
      classifyUpdaterCheckFailure({
        sourceError: new ReleaseFeedPreflightError('manifest-unavailable', 'default', 'bad yaml')
      })
    ).toBe('manifest_invalid')
    expect(classifyUpdaterCheckFailure({ messageCode: 'teamUpdatePolicy' })).toBe('team_policy')
    expect(
      classifyUpdaterCheckFailure({ sourceError: { coded: { messageCode: 'rateLimitedSoon' } } })
    ).toBe('rate_limited')
    expect(classifyUpdaterCheckFailure({ message: 'net::ERR_PROXY_AUTH_REQUESTED (407)' })).toBe(
      'proxy_auth'
    )
    expect(
      classifyUpdaterCheckFailure({
        sourceError: Object.assign(new Error('socket timeout'), { code: 'ETIMEDOUT' })
      })
    ).toBe('timeout')
    expect(classifyUpdaterCheckFailure({ message: 'net::ERR_INTERNET_DISCONNECTED' })).toBe(
      'network_unreachable'
    )
    expect(classifyUpdaterCheckFailure({ message: 'HTTP 503 Service Unavailable' })).toBe(
      'http_status'
    )
    expect(classifyUpdaterCheckFailure({ message: '/home/alice/secret unexpected crash' })).toBe(
      'unclassified_check_error'
    )
  })

  it('classifies download and install failures and maps all Linux recovery reasons', () => {
    expect(
      classifyUpdaterDownloadFailure({ message: 'sha512 checksum mismatch for /tmp/orca.AppImage' })
    ).toBe('checksum_mismatch')
    expect(
      classifyUpdaterDownloadFailure({
        error: Object.assign(new Error('write failed'), { code: 'ENOSPC' })
      })
    ).toBe('disk_space')
    expect(
      classifyUpdaterDownloadFailure({
        error: Object.assign(new Error('reset'), { code: 'ECONNRESET' })
      })
    ).toBe('network_interrupted')
    expect(classifyUpdaterDownloadFailure({ messageCode: 'linuxPackageExternallyManaged' })).toBe(
      'externally_managed'
    )
    expect(classifyUpdaterDownloadFailure({ message: 'arbitrary failure' })).toBe(
      'unclassified_download_error'
    )

    expect(classifyUpdaterInstallFailure({ installBlockReason: 'running-instances' })).toBe(
      'running_instances'
    )
    expect(classifyUpdaterInstallFailure({ installBlockReason: 'busy' })).toBe('busy')
    expect(classifyUpdaterInstallFailure({ installBlockReason: 'unresponsive' })).toBe(
      'unresponsive'
    )
    expect(
      classifyUpdaterInstallFailure({
        message: 'Installer is not signed by the application owner'
      })
    ).toBe('signature_check_blocked')
    expect(
      classifyUpdaterInstallFailure({
        error: Object.assign(new Error('spawn EACCES on noexec mount'), { code: 'EACCES' })
      })
    ).toBe('noexec_or_permission')
    expect(classifyUpdaterInstallFailure({ messageCode: 'serveRestartPrepareFailed' })).toBe(
      'serve_handoff_failed'
    )
    expect(classifyUpdaterInstallFailure({ message: 'unknown native error' })).toBe(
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

  it('rejects free-text fields and "other" reason via strict Zod validation', () => {
    expect(
      appUpdateOutcomeSchema.safeParse({
        outcome: 'check_failed',
        reason: 'other'
      }).success
    ).toBe(false)
    expect(
      appUpdateOutcomeSchema.safeParse({
        outcome: 'download_failed',
        reason: 'disk_space',
        message: '/home/alice/private'
      }).success
    ).toBe(false)
    expect(
      appUpdateOutcomeSchema.safeParse({
        outcome: 'install_failed',
        reason: 'noexec_or_permission',
        path: '/tmp/orca.AppImage'
      }).success
    ).toBe(false)
  })
})

describe('trackUpdaterOutcome consent and session deduplication', () => {
  it('emits nothing when telemetry is opted out', async () => {
    const { initTelemetry } = await import('./client')
    initTelemetry(makeFakeStore(false), (start) => start())
    await Promise.resolve()

    trackUpdaterOutcome({
      outcome: 'check_failed',
      reason: 'network_unreachable',
      userInitiated: true
    })
    trackUpdaterOutcome({ outcome: 'install_started', trigger: 'manual' })

    expect(captureMock).not.toHaveBeenCalled()
  })

  it('deduplicates check_failed once per reason per session while passing distinct reasons and other outcomes', async () => {
    Object.defineProperty(process, 'platform', { value: 'linux' })
    const { initTelemetry, shutdownTelemetry } = await import('./client')
    initTelemetry(makeFakeStore(true), (start) => start())

    trackUpdaterOutcome({
      outcome: 'check_failed',
      reason: 'network_unreachable',
      packageType: 'deb',
      userInitiated: false
    })
    // Same reason in same session is deduplicated.
    trackUpdaterOutcome({
      outcome: 'check_failed',
      reason: 'network_unreachable',
      packageType: 'deb',
      userInitiated: true
    })
    // Distinct check_failed reason is emitted.
    trackUpdaterOutcome({
      outcome: 'check_failed',
      reason: 'timeout',
      packageType: 'deb',
      userInitiated: false
    })
    // Non-check_failed outcomes are not deduplicated.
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

    const captured = captureMock.mock.calls.map(
      ([msg]) =>
        msg as {
          event: string
          properties: Record<string, unknown>
        }
    )
    expect(captured.map((m) => [m.event, m.properties.outcome, m.properties.reason])).toEqual([
      ['app_update_outcome', 'check_failed', 'network_unreachable'],
      ['app_update_outcome', 'check_failed', 'timeout'],
      ['app_update_outcome', 'download_failed', 'disk_space'],
      ['app_update_outcome', 'download_failed', 'disk_space']
    ])
    expect(captured[0].properties.package_type).toBe('deb')
    expect(captured[0].properties.repo_configured).toBe(false)
    expect(captured[2].properties.package_type).toBe('appimage')
    expect('repo_configured' in captured[2].properties).toBe(false)
  })
})

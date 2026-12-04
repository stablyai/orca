import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'

const { netFetchMock, netRequestMock } = vi.hoisted(() => ({
  netFetchMock: vi.fn(),
  netRequestMock: vi.fn()
}))

vi.mock('electron', () => ({
  app: { isPackaged: true, getVersion: () => '2.0.0' },
  net: { fetch: netFetchMock, request: netRequestMock }
}))

import { getUpdateManifestNamesForPlatform } from '../../../shared/updater/release-channel'
import { UpdaterSetup } from '../lifecycle/updater-setup'
import { isBenignCheckFailure, isMissingUpdateManifestFailure } from './updater-fallback'
import { resolveRemoteServerReleaseTarget } from './remote-server-release-policy'
import { resolveHostPinnedRemoteTarget } from './updater-pinned-remote-target'
import {
  getPlatformManifestStatus,
  getRemoteServerRequiredAsset,
  probeRemoteServerTagReadiness
} from './updater-release-readiness'

const RELEASES = 'https://github.com/stablyai/orca/releases'

describe('remote server updater invariants', () => {
  afterEach(() => {
    netFetchMock.mockReset()
    netRequestMock.mockReset()
  })

  it('matches HTTP 404 manifest errors strictly and treats Linux manifests as benign transitions', () => {
    expect(
      isMissingUpdateManifestFailure(
        'HttpError: 503 "https://github.com/stablyai/orca/releases/download/v2.0.404/latest-mac.yml"'
      )
    ).toBe(false)
    expect(
      isMissingUpdateManifestFailure(
        'HttpError: 503 "https://github.com/stablyai/orca/releases/download/v2.1.0/latest-mac.yml" Upstream error 404 while processing request'
      )
    ).toBe(false)
    const multiline503With404Body =
      '503 Service Unavailable\n"https://github.com/stablyai/orca/releases/download/v2.1.0/latest-mac.yml"\nHeaders: {}\nData:\nupstream returned 404 Not Found'
    expect(isMissingUpdateManifestFailure(multiline503With404Body)).toBe(false)
    expect(isMissingUpdateManifestFailure(multiline503With404Body, { statusCode: 503 })).toBe(false)
    expect(
      isMissingUpdateManifestFailure(
        '404 Not Found\n"https://github.com/stablyai/orca/releases/download/v2.1.0/latest-mac.yml"',
        { statusCode: 404 }
      )
    ).toBe(true)
    const linux404 =
      'Cannot find latest-linux-arm64.yml in the latest release artifacts: HttpError: 404'
    expect(isMissingUpdateManifestFailure(linux404)).toBe(true)
    expect(isMissingUpdateManifestFailure('Cannot find latest-linux.yml: HttpError: 404')).toBe(
      true
    )
    const linuxParseErr =
      'Cannot parse update info from latest-linux-arm64.yml in the latest release artifacts: YAMLException: unknown tag\n  Fixed HTTP 404 on startup.'
    expect(
      isMissingUpdateManifestFailure(linuxParseErr, { code: 'ERR_UPDATER_INVALID_UPDATE_INFO' })
    ).toBe(false)
    expect(isMissingUpdateManifestFailure(linuxParseErr)).toBe(false)
    expect(isBenignCheckFailure(linuxParseErr)).toBe(false)
  })

  it('resolves Linux and Windows manifests by arch and guards legacy Linux unknown-arch and invalid YAML', async () => {
    expect(getUpdateManifestNamesForPlatform('win32')).toEqual(['latest.yml'])
    expect(getUpdateManifestNamesForPlatform('win32', 'x64')).toEqual(['latest.yml'])
    expect(getUpdateManifestNamesForPlatform('win32', 'arm64')).toEqual(['latest-arm64.yml'])
    expect(getUpdateManifestNamesForPlatform('linux')).toEqual([
      'latest-linux.yml',
      'latest-linux-arm64.yml'
    ])
    // REST delay history stays arch-agnostic on Linux so cross-arch remote checks never filter by client arch.
    expect(getUpdateManifestNamesForPlatform('linux', 'x64')).toEqual([
      'latest-linux.yml',
      'latest-linux-arm64.yml'
    ])

    // Explicit hostArch narrows live Linux probes to that arch; legacy hosts omitting hostArch keep any-leg fallback (matching baseline and win32).
    const mockAssetResponses = (statuses: Record<string, number>) => {
      netRequestMock.mockImplementation(({ url }: { url: string }) => {
        const req = Object.assign(new EventEmitter(), {
          abort: () => {},
          end: () => {
            queueMicrotask(() => {
              const name = url.split('/').pop() ?? ''
              const code = statuses[name] ?? 404
              if (code === 302) {
                req.emit('redirect', 302, 'GET', 'https://objects.githubusercontent.com/asset')
              } else {
                req.emit('response', { statusCode: code })
              }
            })
          }
        })
        return req
      })
    }
    mockAssetResponses({ 'latest-linux-arm64.yml': 302 })
    await expect(
      probeRemoteServerTagReadiness('v2.2.0', {
        hostPlatform: 'linux',
        hostArch: 'x64',
        installMode: 'supervised-headless-serve',
        desktopWindowStatus: 'openable'
      })
    ).resolves.toEqual({ readiness: 'not-ready', daemonProtocolVersion: null })
    await expect(
      probeRemoteServerTagReadiness('v2.2.0', {
        hostPlatform: 'linux',
        hostArch: 'arm64',
        installMode: 'supervised-headless-serve',
        desktopWindowStatus: 'openable'
      })
    ).resolves.toEqual({ readiness: 'ready', daemonProtocolVersion: null })
    mockAssetResponses({ 'latest-linux.yml': 302, 'latest-linux-arm64.yml': 503 })
    await expect(
      probeRemoteServerTagReadiness('v2.1.0', {
        hostPlatform: 'linux',
        installMode: 'interactive'
      })
    ).resolves.toEqual({ readiness: 'ready', daemonProtocolVersion: null })
    mockAssetResponses({ 'latest-linux.yml': 503, 'latest-linux-arm64.yml': 404 })
    await expect(
      probeRemoteServerTagReadiness('v2.1.0', {
        hostPlatform: 'linux',
        installMode: 'interactive'
      })
    ).resolves.toEqual({ readiness: 'unavailable', daemonProtocolVersion: null })

    expect(
      getRemoteServerRequiredAsset({
        hostPlatform: 'linux',
        hostArch: 'x64',
        installMode: 'supervised-headless-serve',
        releaseArtifact: 'electron',
        desktopWindowStatus: 'openable'
      })
    ).toBe('latest-linux.yml')
    expect(
      getRemoteServerRequiredAsset({
        hostPlatform: 'linux',
        hostArch: 'arm64',
        installMode: 'supervised-headless-serve',
        releaseArtifact: 'electron'
      })
    ).toBe('latest-linux-arm64.yml')
    expect(
      getRemoteServerRequiredAsset({
        hostPlatform: 'linux',
        hostArch: 'x64',
        installMode: 'supervised-headless-serve',
        releaseArtifact: 'orcad-server'
      })
    ).toBe('orca-server-sha256sums.txt')
    expect(
      getRemoteServerRequiredAsset({ hostPlatform: 'linux', installMode: 'interactive' })
    ).toBeUndefined()

    // Delayed Linux x64 check skips an aged-out ARM64-only REST page-1 release and finds x64 v2.1.0 on page 2.
    const now = Date.UTC(2026, 11, 20)
    const dayMs = 24 * 60 * 60 * 1000
    const recentIso = new Date(now - 1 * dayMs).toISOString()
    const eightDaysAgoIso = new Date(now - 8 * dayMs).toISOString()
    const tenDaysAgoIso = new Date(now - 10 * dayMs).toISOString()
    const page1 = [
      ...Array.from({ length: 19 }, (_, idx) => ({
        tag_name: `v2.3.${19 - idx}`,
        draft: false,
        published_at: recentIso,
        assets: [{ name: 'latest-linux.yml' }]
      })),
      {
        tag_name: 'v2.2.0',
        draft: false,
        published_at: eightDaysAgoIso,
        assets: [{ name: 'latest-linux-arm64.yml' }]
      }
    ]
    const page2 = [
      {
        tag_name: 'v2.1.0',
        draft: false,
        published_at: tenDaysAgoIso,
        assets: [{ name: 'latest-linux.yml' }]
      }
    ]
    netFetchMock.mockImplementation((url: string) => {
      if (url === `${RELEASES}.atom`) {
        return Promise.resolve(
          new Response(
            `<feed><entry><link href="${RELEASES}/tag/v2.3.19"/><updated>${recentIso}</updated></entry></feed>`,
            { status: 200 }
          )
        )
      }
      if (url.includes('page=1')) {
        return Promise.resolve(new Response(JSON.stringify(page1), { status: 200 }))
      }
      if (url.includes('page=2')) {
        return Promise.resolve(new Response(JSON.stringify(page2), { status: 200 }))
      }
      return Promise.resolve(new Response('[]', { status: 200 }))
    })
    mockAssetResponses({ 'latest-linux.yml': 302 })
    await expect(
      resolveRemoteServerReleaseTarget(
        {
          currentVersion: '2.0.0',
          hostPlatform: 'linux',
          hostArch: 'x64',
          installMode: 'supervised-headless-serve',
          releaseArtifact: 'electron',
          desktopWindowStatus: 'openable'
        },
        {},
        {
          emergencyFloor: null,
          memberChannel: null,
          getUpdateDelayDays: () => 7
        },
        { now: () => now }
      )
    ).resolves.toMatchObject({ kind: 'target', targetTag: 'v2.1.0' })

    // Malformed HTTP 200 YAML marks invalidManifest=true so Atom fallback can skip it while pinned and /releases/latest report unavailable.
    netFetchMock.mockResolvedValueOnce(new Response('version: [unterminated', { status: 200 }))
    await expect(getPlatformManifestStatus('v2.1.0')).resolves.toEqual({
      readiness: 'not-ready',
      daemonProtocolVersion: null,
      invalidManifest: true
    })

    await expect(
      resolveHostPinnedRemoteTarget({
        rawTag: 'v2.1.0-rc.1',
        currentVersion: '2.0.0',
        variant: 'prerelease',
        team: undefined,
        includePrereleaseActive: true,
        memberChannel: null,
        getUpdateDelayDays: () => 0,
        isStillActive: () => true,
        probeManifest: async () => ({
          readiness: 'not-ready',
          daemonProtocolVersion: null,
          invalidManifest: true
        })
      })
    ).resolves.toEqual({ kind: 'unavailable' })
  })

  it('keeps pinned RC allowPrerelease intact and verifies localJoined preflight, late-join, and handoff paths', async () => {
    const manifestByTag: Record<string, { yaml?: string; assets?: string[] }> = {
      'v2.1.0-rc.1': {
        yaml: 'version: 2.1.0-rc.1\npath: Orca-rc1.zip\n',
        assets: ['Orca-rc1.zip']
      },
      'v2.0.0': {
        yaml: 'version: 2.0.0\npath: Orca-200.zip\nvendor:\n  daemonProtocolVersion: 1\n',
        assets: ['Orca-200.zip']
      },
      'v1.9.9': { yaml: 'version: 1.9.9\npath: Orca-199.zip\n', assets: ['Orca-199.zip'] }
    }
    let feedTags = ['v2.1.0-rc.1', 'v2.0.0', 'v1.9.9']
    netFetchMock.mockImplementation((url: string) => {
      if (url === `${RELEASES}.atom`) {
        const entries = feedTags
          .map((t) => `<entry><link href="${RELEASES}/tag/${t}"/></entry>`)
          .join('')
        return Promise.resolve(new Response(`<feed>${entries}</feed>`, { status: 200 }))
      }
      const match = url.match(/\/releases\/download\/([^/]+)\/(.+)$/)
      const tag = match ? decodeURIComponent(match[1]) : ''
      const entry = manifestByTag[tag]
      return Promise.resolve(
        entry?.yaml ? new Response(entry.yaml, { status: 200 }) : new Response('', { status: 404 })
      )
    })
    netRequestMock.mockImplementation(
      ({ url, redirect }: { url: string; redirect?: 'manual' | 'follow' }) => {
        const req = Object.assign(new EventEmitter(), {
          abort: () => {},
          end: () => {
            queueMicrotask(() => {
              const match = url.match(/\/releases\/download\/([^/]+)\/(.+)$/)
              const tag = match ? decodeURIComponent(match[1]) : ''
              const asset = match ? decodeURIComponent(match[2]) : ''
              if (manifestByTag[tag]?.assets?.includes(asset)) {
                if (redirect === 'follow') {
                  req.emit('response', { statusCode: 200 })
                } else {
                  req.emit('redirect', 302, 'GET', 'https://objects.githubusercontent.com/asset')
                }
              } else {
                req.emit('response', { statusCode: 404 })
              }
            })
          }
        })
        return req
      }
    )

    class InvariantUpdater extends UpdaterSetup {
      readonly setFeedURL = vi.fn()
      resolveCheck!: () => void
      readonly checkForUpdates = vi.fn(
        () =>
          new Promise<void>((resolve) => {
            this.resolveCheck = resolve
          })
      )
      readonly updaterStub = {
        setFeedURL: this.setFeedURL,
        checkForUpdates: this.checkForUpdates,
        allowDowngrade: false,
        disableDifferentialDownload: false,
        allowPrerelease: false
      }
      constructor() {
        super()
        this.autoUpdaterInitialized = true
        this.updateInstallMode = 'interactive'
      }
      protected override getAutoUpdater() {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests feed pinning and allowPrerelease state transitions.
        return this.updaterStub as unknown as ReturnType<UpdaterSetup['getAutoUpdater']>
      }
      protected override scheduleAutomaticUpdateCheck(): void {}
      override getRemoteServerUpdateSupport() {
        return {
          installMode: 'interactive' as const,
          automatic: true,
          reason: 'available' as const,
          releaseArtifact: 'electron' as const
        }
      }
      checkFromLocalMenu(): void {
        this.checkForUpdatesFromMenu()
      }
      triggerFailure(
        message: string,
        source: 'event' | 'promise' = 'promise',
        err: unknown = new Error(message)
      ): Promise<void> {
        return this.sendCheckFailureStatus(message, true, source, err)
      }
      hasPendingPrereleaseFallback(): boolean {
        return this.pendingPrereleaseFallback !== null
      }
      getStatus() {
        return this.currentStatus
      }
      settleNotAvailable(): void {
        this.consumeMissingManifestPrereleaseFallbackResult()
        this.sendStatus({ state: 'not-available', userInitiated: true })
      }
      launchQueuedRemoteHandoff(): void {
        this.currentStatus = { state: 'checking', userInitiated: true }
        this.launchPendingUserInitiatedCheckAfterInFlight({ options: {}, remoteCheck: true })
      }
      startBackgroundCheckForTest(afterCheckingEvent = false): void {
        this.backgroundCheckLaunchPending = !afterCheckingEvent
        this.currentStatus = { state: 'checking' }
        this.activeCheckContext = null
      }
      finishAvailableForTest(version: string): void {
        this.sendStatus({ state: 'available', version, changelog: null })
      }
      getPendingCheck() {
        return this.pendingUserInitiatedCheckAfterInFlight
      }
      isLocalJoined(): boolean {
        return this.activeCheckContext?.localJoined === true
      }
    }

    // 1. Concurrent bare remote check must not reset allowPrerelease during an in-flight pinned RC check,
    //    while explicit remote options (prerelease/delay/perf) queue behind the pin without mutating allowPrerelease early.
    const pinnedUpdater = new InvariantUpdater()
    pinnedUpdater.checkForRemoteServerUpdate('rt_1', { targetTag: 'v2.1.0-rc.1' })
    await vi.waitFor(() => {
      expect(pinnedUpdater.checkForUpdates).toHaveBeenCalledTimes(1)
    })
    expect(pinnedUpdater.updaterStub.allowPrerelease).toBe(true)
    pinnedUpdater.checkForRemoteServerUpdate('rt_1', {})
    expect(pinnedUpdater.updaterStub.allowPrerelease).toBe(true)
    pinnedUpdater.checkForRemoteServerUpdate('rt_1', {
      includePrerelease: false,
      includePerfPrerelease: false
    })
    expect(pinnedUpdater.getPendingCheck()).toBeNull()
    pinnedUpdater.checkForRemoteServerUpdate('rt_1', {
      includePrerelease: true,
      ignoreUpdateDelay: true
    })
    expect(pinnedUpdater.getPendingCheck()?.options).toMatchObject({
      includePrerelease: true,
      ignoreUpdateDelay: true
    })
    pinnedUpdater.checkForRemoteServerUpdate('rt_1', { includePerfPrerelease: true })
    expect(pinnedUpdater.getPendingCheck()?.options.includePerfPrerelease).toBe(true)
    pinnedUpdater.resolveCheck()
    pinnedUpdater.settleNotAvailable()

    // 2. Plain local click during remote prerelease check sets localJoined, skips daemon-protocol-held v2.0.0,
    //    retries v1.9.9, and consumes concurrent event+promise primary 404s without leaking pendingPrereleaseFallback.
    const lateJoinUpdater = new InvariantUpdater()
    lateJoinUpdater.checkForRemoteServerUpdate('rt_1', { includePrerelease: true })
    await vi.waitFor(() => {
      expect(lateJoinUpdater.setFeedURL).toHaveBeenCalledTimes(1)
    })
    lateJoinUpdater.checkFromLocalMenu()
    expect(lateJoinUpdater.isLocalJoined()).toBe(true)
    const missing404 = 'Cannot find latest-mac.yml in release artifacts: HttpError: 404'
    const sharedErr = new Error(missing404)
    await Promise.all([
      lateJoinUpdater.triggerFailure(missing404, 'event', sharedErr),
      lateJoinUpdater.triggerFailure(missing404, 'promise', sharedErr)
    ])
    expect(lateJoinUpdater.setFeedURL).toHaveBeenLastCalledWith(
      expect.objectContaining({ url: `${RELEASES}/download/v1.9.9` })
    )
    lateJoinUpdater.settleNotAvailable()
    expect(lateJoinUpdater.hasPendingPrereleaseFallback()).toBe(false)

    // 3. Preflight localJoined skips daemon-protocol-held v2.0.0 and pins ready v1.9.9 when v2.1.0 is unready.
    feedTags = ['v2.1.0', 'v2.0.0', 'v1.9.9']
    const preflightJoinUpdater = new InvariantUpdater()
    preflightJoinUpdater.checkForRemoteServerUpdate('rt_1', {})
    preflightJoinUpdater.checkFromLocalMenu()
    await vi.waitFor(() => {
      expect(preflightJoinUpdater.setFeedURL).toHaveBeenCalledWith(
        expect.objectContaining({ url: `${RELEASES}/download/v1.9.9` })
      )
    })
    // Local-joined post-preflight failure without fallback must publish updateServerUnreachable (not releaseNotReady).
    await preflightJoinUpdater.triggerFailure(missing404, 'promise')
    expect(preflightJoinUpdater.getStatus()).toMatchObject({
      state: 'error',
      messageCode: 'updateServerUnreachable'
    })

    // 4. Local join during the 0ms queued-check handoff tick survives into the launched check context.
    const handoffUpdater = new InvariantUpdater()
    handoffUpdater.launchQueuedRemoteHandoff()
    handoffUpdater.checkFromLocalMenu()
    await vi.waitFor(() => {
      expect(handoffUpdater.setFeedURL).toHaveBeenCalledWith(
        expect.objectContaining({ url: `${RELEASES}/download/v1.9.9` })
      )
    })
    expect(handoffUpdater.isLocalJoined()).toBe(true)

    // 5. Queued unpinned remote check carries localJoined both when queued during a local check
    //    and when a local click arrives while an unpinned remote check is already queued.
    const localThenRemoteUpdater = new InvariantUpdater()
    localThenRemoteUpdater.checkFromLocalMenu()
    localThenRemoteUpdater.checkForRemoteServerUpdate('rt_1', { includePrerelease: true })
    await vi.waitFor(() => {
      expect(localThenRemoteUpdater.setFeedURL).toHaveBeenCalledTimes(1)
    })
    localThenRemoteUpdater.settleNotAvailable()
    await vi.waitFor(() => {
      expect(localThenRemoteUpdater.setFeedURL).toHaveBeenCalledTimes(2)
    })
    expect(localThenRemoteUpdater.isLocalJoined()).toBe(true)
    expect(localThenRemoteUpdater.setFeedURL).toHaveBeenLastCalledWith(
      expect.objectContaining({ url: `${RELEASES}/download/v1.9.9` })
    )

    const queuedThenLocalUpdater = new InvariantUpdater()
    queuedThenLocalUpdater.checkForRemoteServerUpdate('rt_1', {})
    queuedThenLocalUpdater.checkForRemoteServerUpdate('rt_1', { includePrerelease: true })
    queuedThenLocalUpdater.checkFromLocalMenu()
    queuedThenLocalUpdater.settleNotAvailable()
    await vi.waitFor(() => {
      expect(queuedThenLocalUpdater.setFeedURL).toHaveBeenCalledWith(
        expect.objectContaining({ url: `${RELEASES}/download/v1.9.9` })
      )
    })
    expect(queuedThenLocalUpdater.isLocalJoined()).toBe(true)

    // 6. Bare remote check during an unpromoted background check queues with onlyOnPublishingWindowFallback
    //    so verified available offers publish immediately (no redundant probe) while publishing-window fallbacks recheck.
    const remoteDuringBgAvailable = new InvariantUpdater()
    remoteDuringBgAvailable.startBackgroundCheckForTest(true)
    remoteDuringBgAvailable.checkForRemoteServerUpdate('rt_1', {})
    expect(remoteDuringBgAvailable.getPendingCheck()).toMatchObject({
      remoteCheck: true,
      onlyOnPublishingWindowFallback: true
    })
    remoteDuringBgAvailable.finishAvailableForTest('2.1.0')
    expect(remoteDuringBgAvailable.getStatus()).toMatchObject({
      state: 'available',
      version: '2.1.0'
    })
    expect(remoteDuringBgAvailable.getPendingCheck()).toBeNull()

    const remotePromotedBg = new InvariantUpdater()
    remotePromotedBg.startBackgroundCheckForTest(true)
    remotePromotedBg.checkForRemoteServerUpdate('rt_1', {})
    expect(remotePromotedBg.getPendingCheck()?.localJoined).toBeUndefined()
    remotePromotedBg.checkForRemoteServerUpdate('rt_1', { includePrerelease: true })
    expect(remotePromotedBg.getPendingCheck()?.localJoined).toBeUndefined()

    const localPromotedBg = new InvariantUpdater()
    localPromotedBg.startBackgroundCheckForTest(true)
    localPromotedBg.checkFromLocalMenu()
    localPromotedBg.checkForRemoteServerUpdate('rt_1', { includePrerelease: true })
    expect(localPromotedBg.getPendingCheck()?.localJoined).toBe(true)
  })
})

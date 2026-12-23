import { describe, expect, it } from 'vitest'
import { MOBILE_WEB_BUNDLE_CAPABILITY } from '../../../../src/shared/mobile-web-bundle/mobile-web-bundle-capability'
import type { MobileWebPageRoute } from '../routing/page-route-policy'
import {
  createMobileWebShellSession,
  reduceMobileWebShellSession
} from '../session/mobile-web-shell-session'
import type {
  CachedGeneration,
  MobileWebShellGates,
  MobileWebShellManifestFacts,
  MobileWebShellSession
} from '../session/mobile-web-shell-session-contract'

const ROUTES: MobileWebPageRoute[] = [{ pathname: '/h/[hostId]', grants: [] }]

const COMPAT = {
  schemaVersion: 1,
  runtimeProtocolVersion: 1,
  minCompatibleRuntimeProtocolVersion: 1,
  pageVersion: 4
}

function gates(overrides: Partial<MobileWebShellGates> = {}): MobileWebShellGates {
  return {
    statusPending: false,
    statusReadable: true,
    reachability: 'connected',
    hostCapabilities: [MOBILE_WEB_BUNDLE_CAPABILITY],
    hostStatus: { protocolVersion: 1, minCompatibleMobileVersion: 1 },
    ...overrides
  }
}

function cached(buildId: string): CachedGeneration {
  return {
    buildId,
    directory: `/cache/host-1/generations/${buildId}`,
    totalBytes: 5_400_000,
    routes: ROUTES,
    compat: COMPAT
  }
}

function manifest(buildId: string): MobileWebShellManifestFacts {
  return {
    ...COMPAT,
    buildId,
    totalBytes: 5_400_000,
    totalAssets: 12,
    routes: ROUTES
  }
}

function activateFromDownload(buildId: string): MobileWebShellSession {
  const s1 = reduceMobileWebShellSession(createMobileWebShellSession('/h/host-1'), {
    type: 'gates-changed',
    gates: gates()
  })
  const s2 = reduceMobileWebShellSession(s1.session, {
    type: 'cache-read',
    flow: s1.session.flow,
    generation: null
  })
  const s3 = reduceMobileWebShellSession(s2.session, {
    type: 'manifest-read',
    flow: s2.session.flow,
    manifest: manifest(buildId)
  })
  const s4 = reduceMobileWebShellSession(s3.session, {
    type: 'download-staged',
    flow: s3.session.flow
  })
  const s5 = reduceMobileWebShellSession(s4.session, {
    type: 'activated',
    flow: s4.session.flow,
    generationDirectory: cached(buildId).directory,
    sessionId: 'session-1',
    buildId,
    totalBytes: 5_400_000,
    elapsedMs: 1200
  })
  return s5.session
}

function activateFromCache(buildId: string): MobileWebShellSession {
  const s1 = reduceMobileWebShellSession(createMobileWebShellSession('/h/host-1'), {
    type: 'gates-changed',
    gates: gates()
  })
  const s2 = reduceMobileWebShellSession(s1.session, {
    type: 'cache-read',
    flow: s1.session.flow,
    generation: cached(buildId)
  })
  const s3 = reduceMobileWebShellSession(s2.session, {
    type: 'activated',
    flow: s2.session.flow,
    generationDirectory: cached(buildId).directory,
    sessionId: 'session-1',
    buildId,
    totalBytes: 5_400_000,
    elapsedMs: 40
  })
  return s3.session
}

describe('shell failure recovery invariants', () => {
  it('never wipes or redownloads a freshly verified build on Retry, surfaces sameBuildFailed, and downloads when the host advertises a newer build', () => {
    const ready = activateFromDownload('build-a')

    // First failure auto-remounts once; second failure surfaces the failed screen.
    const remount = reduceMobileWebShellSession(ready, {
      type: 'shell-failed',
      reason: 'document-load-failed'
    })
    expect(remount.effects).toEqual([{ kind: 'remount' }])
    const failed = reduceMobileWebShellSession(remount.session, {
      type: 'shell-failed',
      reason: 'document-load-failed'
    })
    expect(failed.session.state).toEqual({
      kind: 'failed',
      reason: 'document-load-failed',
      retriedOnce: false,
      buildId: 'build-a'
    })

    // Retry checks manifest first without deleting cache.
    const retry = reduceMobileWebShellSession(failed.session, { type: 'retry-pressed' })
    expect(retry.effects).toEqual([{ kind: 'open-cache' }])

    const cacheRead = reduceMobileWebShellSession(retry.session, {
      type: 'cache-read',
      flow: retry.session.flow,
      generation: cached('build-a')
    })
    expect(cacheRead.effects).toEqual([{ kind: 'read-manifest' }])

    // A gate reconnect before the manifest replies keeps manifestFirst armed instead of reopening the failed build directly.
    const gateDropped = reduceMobileWebShellSession(cacheRead.session, {
      type: 'gates-changed',
      gates: gates({ reachability: 'connecting' })
    })
    const gateRestored = reduceMobileWebShellSession(gateDropped.session, {
      type: 'gates-changed',
      gates: gates()
    })
    const cacheAfterReconnect = reduceMobileWebShellSession(gateRestored.session, {
      type: 'cache-read',
      flow: gateRestored.session.flow,
      generation: cached('build-a')
    })
    expect(cacheAfterReconnect.effects).toEqual([{ kind: 'read-manifest' }])

    // Same buildId on host: reopens local verified generation with zero download or delete-cache.
    const sameBuild = reduceMobileWebShellSession(cacheAfterReconnect.session, {
      type: 'manifest-read',
      flow: cacheAfterReconnect.session.flow,
      manifest: manifest('build-a')
    })
    expect(sameBuild.effects.map((effect) => effect.kind)).toEqual([
      'open-generation',
      'forget-update-failures'
    ])

    const reopened = reduceMobileWebShellSession(sameBuild.session, {
      type: 'activated',
      flow: sameBuild.session.flow,
      generationDirectory: cached('build-a').directory,
      sessionId: 'session-2',
      buildId: 'build-a',
      totalBytes: 5_400_000,
      elapsedMs: 30
    })
    const failedAgain = reduceMobileWebShellSession(reopened.session, {
      type: 'shell-failed',
      reason: 'document-load-failed'
    })
    expect(failedAgain.effects).toEqual([])
    expect(failedAgain.session.state).toEqual({
      kind: 'failed',
      reason: 'document-load-failed',
      retriedOnce: false,
      buildId: 'build-a',
      sameBuildFailed: true
    })

    // Once the desktop updates to build-b, the next Retry downloads build-b immediately.
    const nextRetry = reduceMobileWebShellSession(failedAgain.session, { type: 'retry-pressed' })
    const nextCache = reduceMobileWebShellSession(nextRetry.session, {
      type: 'cache-read',
      flow: nextRetry.session.flow,
      generation: cached('build-a')
    })
    expect(nextCache.effects).toEqual([{ kind: 'read-manifest' }])
    const newerBuild = reduceMobileWebShellSession(nextCache.session, {
      type: 'manifest-read',
      flow: nextCache.session.flow,
      manifest: manifest('build-b')
    })
    expect(newerBuild.effects).toEqual([{ kind: 'download' }])
    expect(newerBuild.session.requestedBuildId).toBe('build-b')
  })

  it('allows at most one fresh redownload for a previously-cached build after checking the manifest, then switches to no-redownload handling', () => {
    const ready = activateFromCache('build-a')
    const remount = reduceMobileWebShellSession(ready, {
      type: 'shell-failed',
      reason: 'document-load-failed'
    })
    const failed = reduceMobileWebShellSession(remount.session, {
      type: 'shell-failed',
      reason: 'document-load-failed'
    })

    // Retry checks manifest first before deciding whether to wipe the old cache.
    const retry1 = reduceMobileWebShellSession(failed.session, { type: 'retry-pressed' })
    expect(retry1.effects).toEqual([{ kind: 'open-cache' }])
    const cache1 = reduceMobileWebShellSession(retry1.session, {
      type: 'cache-read',
      flow: retry1.session.flow,
      generation: cached('build-a')
    })
    expect(cache1.effects).toEqual([{ kind: 'read-manifest' }])

    // If the host already has build-b, download build-b directly without an extra delete-cache.
    const newer = reduceMobileWebShellSession(cache1.session, {
      type: 'manifest-read',
      flow: cache1.session.flow,
      manifest: manifest('build-b')
    })
    expect(newer.effects).toEqual([{ kind: 'download' }])

    // If the host still serves build-a, allow ONE clean delete-cache + download and clear cached ref.
    const redownload = reduceMobileWebShellSession(cache1.session, {
      type: 'manifest-read',
      flow: cache1.session.flow,
      manifest: manifest('build-a')
    })
    expect(redownload.effects).toEqual([{ kind: 'delete-cache' }, { kind: 'download' }])
    expect(redownload.session.cached).toBeNull()

    // Complete that one fresh download; if build-a still fails, Retry must never redownload build-a again.
    const staged = reduceMobileWebShellSession(redownload.session, {
      type: 'download-staged',
      flow: redownload.session.flow
    })
    const activated = reduceMobileWebShellSession(staged.session, {
      type: 'activated',
      flow: staged.session.flow,
      generationDirectory: cached('build-a').directory,
      sessionId: 'session-2',
      buildId: 'build-a',
      totalBytes: 5_400_000,
      elapsedMs: 900
    })
    const remount2 = reduceMobileWebShellSession(activated.session, {
      type: 'shell-failed',
      reason: 'document-load-failed'
    })
    const failed2 = reduceMobileWebShellSession(remount2.session, {
      type: 'shell-failed',
      reason: 'document-load-failed'
    })

    const retry2 = reduceMobileWebShellSession(failed2.session, { type: 'retry-pressed' })
    const cache2 = reduceMobileWebShellSession(retry2.session, {
      type: 'cache-read',
      flow: retry2.session.flow,
      generation: cached('build-a')
    })
    const sameAgain = reduceMobileWebShellSession(cache2.session, {
      type: 'manifest-read',
      flow: cache2.session.flow,
      manifest: manifest('build-a')
    })
    expect(sameAgain.effects.map((effect) => effect.kind)).toEqual([
      'open-generation',
      'forget-update-failures'
    ])
  })

  it('allows one post-activation cache repair on generation-unreadable even after download, then prevents infinite redownloads', () => {
    // Old cached build gets one auto-refetch on generation-unreadable.
    const fromCache = activateFromCache('build-a')
    const autoRefetch = reduceMobileWebShellSession(fromCache, {
      type: 'shell-failed',
      reason: 'generation-unreadable'
    })
    expect(autoRefetch.effects).toEqual([{ kind: 'delete-cache' }, { kind: 'open-cache' }])

    // Freshly downloaded build also gets one cache-repair refetch if local files become unreadable post-activation.
    const fromDownload = activateFromDownload('build-a')
    const repaired = reduceMobileWebShellSession(fromDownload, {
      type: 'shell-failed',
      reason: 'generation-unreadable'
    })
    expect(repaired.effects).toEqual([{ kind: 'delete-cache' }, { kind: 'open-cache' }])
    expect(repaired.session.repairedGenerationBuildId).toBe('build-a')

    // Complete the repair download; if build-a still fails with generation-unreadable, stop without looping.
    const afterCacheClear = reduceMobileWebShellSession(repaired.session, {
      type: 'cache-read',
      flow: repaired.session.flow,
      generation: null
    })
    const repairManifest = reduceMobileWebShellSession(afterCacheClear.session, {
      type: 'manifest-read',
      flow: afterCacheClear.session.flow,
      manifest: manifest('build-a')
    })
    const repairStaged = reduceMobileWebShellSession(repairManifest.session, {
      type: 'download-staged',
      flow: repairManifest.session.flow
    })
    const repairActivated = reduceMobileWebShellSession(repairStaged.session, {
      type: 'activated',
      flow: repairStaged.session.flow,
      generationDirectory: cached('build-a').directory,
      sessionId: 'session-2',
      buildId: 'build-a',
      totalBytes: 5_400_000,
      elapsedMs: 900
    })
    const failed = reduceMobileWebShellSession(repairActivated.session, {
      type: 'shell-failed',
      reason: 'generation-unreadable'
    })
    expect(failed.effects).toEqual([])
    expect(failed.session.state).toEqual({
      kind: 'failed',
      reason: 'generation-unreadable',
      retriedOnce: true,
      buildId: 'build-a'
    })

    // Subsequent Retry on the already-repaired build does not redownload infinitely; it reopens and surfaces sameBuildFailed.
    const retry = reduceMobileWebShellSession(failed.session, { type: 'retry-pressed' })
    expect(retry.effects).toEqual([{ kind: 'open-cache' }])
    const cache = reduceMobileWebShellSession(retry.session, {
      type: 'cache-read',
      flow: retry.session.flow,
      generation: cached('build-a')
    })
    const same = reduceMobileWebShellSession(cache.session, {
      type: 'manifest-read',
      flow: cache.session.flow,
      manifest: manifest('build-a')
    })
    expect(same.effects.map((effect) => effect.kind)).toEqual([
      'open-generation',
      'forget-update-failures'
    ])
    const reopened = reduceMobileWebShellSession(same.session, {
      type: 'activated',
      flow: same.session.flow,
      generationDirectory: cached('build-a').directory,
      sessionId: 'session-3',
      buildId: 'build-a',
      totalBytes: 5_400_000,
      elapsedMs: 25
    })
    const failedAgain = reduceMobileWebShellSession(reopened.session, {
      type: 'shell-failed',
      reason: 'generation-unreadable'
    })
    expect(failedAgain.effects).toEqual([])
    expect(failedAgain.session.state).toEqual({
      kind: 'failed',
      reason: 'generation-unreadable',
      retriedOnce: false,
      buildId: 'build-a',
      sameBuildFailed: true
    })

    // If generation-unreadable occurred while gates were absent (no auto-refetch), an offline Retry must not burn repair budget;
    // the subsequent online Retry performs that one cache repair when delete-cache is actually emitted.
    const offlineFailed = reduceMobileWebShellSession(
      { ...fromDownload, gates: null },
      { type: 'shell-failed', reason: 'generation-unreadable' }
    )
    expect(offlineFailed.effects).toEqual([])
    const offlineRetry = reduceMobileWebShellSession(
      { ...offlineFailed.session, gates: gates({ reachability: 'unreachable', retrying: false }) },
      { type: 'retry-pressed' }
    )
    expect(offlineRetry.session.repairedGenerationBuildId).toBeNull()
    const offlineCache = reduceMobileWebShellSession(offlineRetry.session, {
      type: 'cache-read',
      flow: offlineRetry.session.flow,
      generation: cached('build-a')
    })
    expect(offlineCache.session.repairedGenerationBuildId).toBeNull()
    const retryOnline = reduceMobileWebShellSession(
      { ...offlineFailed.session, gates: gates() },
      { type: 'retry-pressed' }
    )
    expect(retryOnline.session.repairedGenerationBuildId).toBeNull()
    const retryCache = reduceMobileWebShellSession(retryOnline.session, {
      type: 'cache-read',
      flow: retryOnline.session.flow,
      generation: cached('build-a')
    })
    const retryRepair = reduceMobileWebShellSession(retryCache.session, {
      type: 'manifest-read',
      flow: retryCache.session.flow,
      manifest: manifest('build-a')
    })
    expect(retryRepair.effects).toEqual([{ kind: 'delete-cache' }, { kind: 'download' }])
    expect(retryRepair.session.repairedGenerationBuildId).toBe('build-a')
  })

  it('preserves page-fault details and deadline causes, and clears sameBuildReopened once a retry paints', () => {
    const ready = activateFromDownload('build-a')
    const remount = reduceMobileWebShellSession(ready, {
      type: 'shell-failed',
      reason: 'page-fault',
      detail: 'URIError: URI malformed'
    })
    const faulted = reduceMobileWebShellSession(remount.session, {
      type: 'shell-failed',
      reason: 'page-fault',
      detail: 'URIError: URI malformed'
    })
    expect(faulted.session.state).toEqual({
      kind: 'failed',
      reason: 'page-fault',
      retriedOnce: false,
      buildId: 'build-a',
      detail: 'URIError: URI malformed'
    })

    // Retry reopens same build; if it recovers and paints, a later deadline failure must not flag sameBuildFailed.
    const retry = reduceMobileWebShellSession(faulted.session, { type: 'retry-pressed' })
    const cache = reduceMobileWebShellSession(retry.session, {
      type: 'cache-read',
      flow: retry.session.flow,
      generation: cached('build-a')
    })
    const same = reduceMobileWebShellSession(cache.session, {
      type: 'manifest-read',
      flow: cache.session.flow,
      manifest: manifest('build-a')
    })
    const reopened = reduceMobileWebShellSession(same.session, {
      type: 'activated',
      flow: same.session.flow,
      generationDirectory: cached('build-a').directory,
      sessionId: 'session-2',
      buildId: 'build-a',
      totalBytes: 5_400_000,
      elapsedMs: 20
    })
    const painted = reduceMobileWebShellSession(reopened.session, { type: 'page-painted' })
    expect(painted.session.sameBuildReopened).toBe(false)

    // Document-load and page-ready deadlines carry their specific detailKind.
    const docTimedOut1 = reduceMobileWebShellSession(ready, {
      type: 'document-load-deadline',
      flow: ready.flow
    })
    const docTimedOut2 = reduceMobileWebShellSession(docTimedOut1.session, {
      type: 'document-load-deadline',
      flow: docTimedOut1.session.flow
    })
    expect(docTimedOut2.session.state).toEqual({
      kind: 'failed',
      reason: 'document-load-failed',
      retriedOnce: false,
      buildId: 'build-a',
      detailKind: 'document-load-deadline'
    })

    const docLoaded = reduceMobileWebShellSession(ready, { type: 'document-loaded' })
    const readyTimedOut1 = reduceMobileWebShellSession(docLoaded.session, {
      type: 'page-ready-deadline',
      flow: docLoaded.session.flow
    })
    const readyTimedOut2 = reduceMobileWebShellSession(readyTimedOut1.session, {
      type: 'page-ready-deadline',
      flow: readyTimedOut1.session.flow
    })
    expect(readyTimedOut2.session.state).toEqual({
      kind: 'failed',
      reason: 'document-load-failed',
      retriedOnce: false,
      buildId: 'build-a',
      detailKind: 'page-ready-deadline'
    })
  })

  it('rechecks the manifest before walling on route-unsupported, upgrades a stale cache, never falls back to the unsupported build, and waits offline until reconnect', () => {
    // Cached old build + desktop already updated: rechecks manifest and downloads the new build.
    const cachedOld = activateFromCache('build-old')
    const recheck = reduceMobileWebShellSession(cachedOld, { type: 'route-unsupported' })
    expect(recheck.session.state).toEqual({ kind: 'checking' })
    expect(recheck.effects).toEqual([{ kind: 'open-cache' }])
    const cacheForUpdate = reduceMobileWebShellSession(recheck.session, {
      type: 'cache-read',
      flow: recheck.session.flow,
      generation: cached('build-old')
    })
    expect(cacheForUpdate.effects).toEqual([{ kind: 'read-manifest' }])
    const newer = reduceMobileWebShellSession(cacheForUpdate.session, {
      type: 'manifest-read',
      flow: cacheForUpdate.session.flow,
      manifest: manifest('build-new')
    })
    expect(newer.session.state.kind).toBe('fetching')
    expect(newer.effects).toEqual([{ kind: 'download' }])

    // If downloading the newer build fails, never reopen the unsupported cached build in a loop.
    const dlFailed = reduceMobileWebShellSession(newer.session, {
      type: 'download-failed',
      flow: newer.session.flow,
      cause: { reason: 'connection-lost', hostCode: null }
    })
    expect(dlFailed.session.state).toEqual({
      kind: 'failed',
      reason: 'download-failed',
      retriedOnce: false
    })

    // Cached old build + desktop still serves the same old build: walls immediately with no remount or redownload.
    const stillOld = reduceMobileWebShellSession(cacheForUpdate.session, {
      type: 'manifest-read',
      flow: cacheForUpdate.session.flow,
      manifest: manifest('build-old')
    })
    expect(stillOld.session.state).toEqual({
      kind: 'wall',
      verdict: { kind: 'blocked', reason: 'page-route-unlisted' }
    })
    expect(stillOld.effects).toEqual([])

    // Returning from background or reconnecting after a desktop update rechecks the manifest from the wall.
    const resumedWall = reduceMobileWebShellSession(stillOld.session, { type: 'app-resumed' })
    expect(resumedWall.session.state).toEqual({ kind: 'checking' })
    expect(resumedWall.effects).toEqual([{ kind: 'open-cache' }])
    const wallOffline = reduceMobileWebShellSession(stillOld.session, {
      type: 'gates-changed',
      gates: gates({ reachability: 'unreachable' })
    })
    expect(wallOffline.session.state).toEqual(stillOld.session.state)
    const wallReconnected = reduceMobileWebShellSession(wallOffline.session, {
      type: 'gates-changed',
      gates: gates({ reachability: 'connected' })
    })
    expect(wallReconnected.session.state).toEqual({ kind: 'checking' })
    expect(wallReconnected.effects).toEqual([{ kind: 'open-cache' }])

    // If a foreground download must defer because another mounted page still holds the old build, wall cleanly with bundle-swap-deferred.
    const stagedNewer = reduceMobileWebShellSession(newer.session, {
      type: 'download-staged',
      flow: newer.session.flow
    })
    const deferredNewer = reduceMobileWebShellSession(stagedNewer.session, {
      type: 'download-deferred',
      flow: stagedNewer.session.flow
    })
    expect(deferredNewer.session.state).toEqual({
      kind: 'wall',
      verdict: { kind: 'blocked', reason: 'bundle-swap-deferred' }
    })

    // A bundle-swap-deferred wall with no prior route refusal still rechecks on resume and reconnect.
    const unlistedStart = reduceMobileWebShellSession(createMobileWebShellSession('/h/host-1'), {
      type: 'gates-changed',
      gates: gates()
    })
    const unlistedCache = reduceMobileWebShellSession(unlistedStart.session, {
      type: 'cache-read',
      flow: unlistedStart.session.flow,
      generation: null
    })
    const unlistedManifest = reduceMobileWebShellSession(unlistedCache.session, {
      type: 'manifest-read',
      flow: unlistedCache.session.flow,
      manifest: manifest('build-new')
    })
    const unlistedDeferred = reduceMobileWebShellSession(unlistedManifest.session, {
      type: 'download-deferred',
      flow: unlistedManifest.session.flow
    })
    expect(unlistedDeferred.session.unsupportedBuildId).toBeNull()
    expect(
      reduceMobileWebShellSession(unlistedDeferred.session, { type: 'app-resumed' }).session.state
    ).toEqual({ kind: 'checking' })
    const unlistedOffline = reduceMobileWebShellSession(unlistedDeferred.session, {
      type: 'gates-changed',
      gates: gates({ reachability: 'unreachable' })
    })
    expect(
      reduceMobileWebShellSession(unlistedOffline.session, {
        type: 'gates-changed',
        gates: gates({ reachability: 'connected' })
      }).session.state
    ).toEqual({ kind: 'checking' })

    // Freshly downloaded build that still refuses the route walls immediately without rechecking or remounting.
    const freshOld = activateFromDownload('build-old')
    const freshWall = reduceMobileWebShellSession(freshOld, { type: 'route-unsupported' })
    expect(freshWall.session.state).toEqual({
      kind: 'wall',
      verdict: { kind: 'blocked', reason: 'page-route-unlisted' }
    })
    expect(freshWall.effects).toEqual([])

    // If a newer manifest was already observed behind a downloaded build, route-unsupported rechecks instead of walling.
    const superseded = reduceMobileWebShellSession(freshOld, {
      type: 'manifest-read',
      flow: freshOld.flow,
      manifest: manifest('build-new')
    })
    const supersededRecheck = reduceMobileWebShellSession(superseded.session, {
      type: 'route-unsupported'
    })
    expect(supersededRecheck.session.state).toEqual({ kind: 'checking' })
    expect(supersededRecheck.effects).toEqual([{ kind: 'open-cache' }])

    // Offline cached old build settles to offline (not a false update wall), then checks manifest on reconnect.
    const offlineStart = reduceMobileWebShellSession(createMobileWebShellSession('/h/host-1'), {
      type: 'gates-changed',
      gates: gates({ reachability: 'unreachable' })
    })
    const offlineCache = reduceMobileWebShellSession(offlineStart.session, {
      type: 'cache-read',
      flow: offlineStart.session.flow,
      generation: cached('build-old')
    })
    const offlineReady = reduceMobileWebShellSession(offlineCache.session, {
      type: 'activated',
      flow: offlineCache.session.flow,
      generationDirectory: cached('build-old').directory,
      sessionId: 'session-offline',
      buildId: 'build-old',
      totalBytes: 5_400_000,
      elapsedMs: 10
    })
    const offlineUnsupported = reduceMobileWebShellSession(offlineReady.session, {
      type: 'route-unsupported'
    })
    expect(offlineUnsupported.session.state).toEqual({ kind: 'offline' })
    const reconnected = reduceMobileWebShellSession(offlineUnsupported.session, {
      type: 'gates-changed',
      gates: gates({ reachability: 'connected' })
    })
    const reconnectedCache = reduceMobileWebShellSession(reconnected.session, {
      type: 'cache-read',
      flow: reconnected.session.flow,
      generation: cached('build-old')
    })
    expect(reconnectedCache.effects).toEqual([{ kind: 'read-manifest' }])
  })
})

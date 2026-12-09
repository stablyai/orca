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
    expect(sameBuild.effects.map((effect) => effect.kind)).toEqual(['open-generation'])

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
    expect(sameAgain.effects.map((effect) => effect.kind)).toEqual(['open-generation'])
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
    expect(same.effects.map((effect) => effect.kind)).toEqual(['open-generation'])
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

  it('enforces a unified 1-auto-remount budget per foreground recovery round across watchdog timeout, deadlines, renderer loss, and page faults while preserving verified cache', () => {
    const cachedReady = activateFromCache('build-a')
    const readyPage = reduceMobileWebShellSession(cachedReady, { type: 'page-ready' }).session
    const paintedPage = reduceMobileWebShellSession(readyPage, { type: 'page-painted' }).session
    expect(paintedPage.autoRemountedOnce).toBe(false)

    // 1. Watchdog timeout consumes the shared 1-auto-remount allowance and remounts onto session-2.
    const watchdogRemount = reduceMobileWebShellSession(paintedPage, {
      type: 'page-liveness-timeout',
      flow: paintedPage.flow,
      sessionId: 'session-1'
    })
    expect(watchdogRemount.effects).toEqual([{ kind: 'remount' }])
    expect(watchdogRemount.session.autoRemountedOnce).toBe(true)

    const gen2 = reduceMobileWebShellSession(watchdogRemount.session, {
      type: 'remounted',
      flow: watchdogRemount.session.flow,
      sessionId: 'session-2'
    })
    expect(gen2.session.autoRemountedOnce).toBe(true)
    expect(gen2.effects).toEqual([{ kind: 'await-document-load' }])

    // 2. Generation 2 loads HTML but never sends ready -> page-ready-deadline enters Retry (failed)
    // with ZERO second auto-remount and ZERO delete-cache, preserving the verified build cache.
    const gen2Loaded = reduceMobileWebShellSession(gen2.session, { type: 'document-loaded' })
    expect(gen2Loaded.effects).toEqual([{ kind: 'await-page-ready' }])
    const exhausted = reduceMobileWebShellSession(gen2Loaded.session, {
      type: 'page-ready-deadline',
      flow: gen2Loaded.session.flow
    })
    expect(exhausted.effects).toEqual([])
    expect(exhausted.session.state).toEqual({
      kind: 'failed',
      reason: 'document-load-failed',
      retriedOnce: false,
      buildId: 'build-a',
      detailKind: 'page-ready-deadline',
      preserveCacheOnRetry: true
    })

    // 3. Explicit Retry refills the 1-auto-remount allowance and reopens cached build-a without delete-cache.
    const retried = reduceMobileWebShellSession(exhausted.session, { type: 'retry-pressed' })
    expect(retried.session.autoRemountedOnce).toBe(false)
    expect(retried.effects).toEqual([{ kind: 'open-cache' }])
    const retryCache = reduceMobileWebShellSession(retried.session, {
      type: 'cache-read',
      flow: retried.session.flow,
      generation: cached('build-a')
    })
    const retryManifest = reduceMobileWebShellSession(retryCache.session, {
      type: 'manifest-read',
      flow: retryCache.session.flow,
      manifest: manifest('build-a')
    })
    expect(retryManifest.effects.map((effect) => effect.kind)).toEqual(['open-generation'])

    // 4. Cross-failure combination: reclaimed render-process-gone spends the shared 1-auto-remount budget,
    // so a subsequent document-load-deadline or page-fault before page-painted does NOT remount a second time.
    const reclaimedRemount = reduceMobileWebShellSession(paintedPage, {
      type: 'shell-failed',
      reason: 'render-process-gone',
      reclaimed: true
    })
    expect(reclaimedRemount.effects).toEqual([{ kind: 'remount', inForeground: true }])
    expect(reclaimedRemount.session.autoRemountedOnce).toBe(true)

    const reclaimedGen2 = reduceMobileWebShellSession(reclaimedRemount.session, {
      type: 'remounted',
      flow: reclaimedRemount.session.flow,
      sessionId: 'session-3'
    })
    // Even if page-ready arrives (or swapSafe is exchanged outside the reducer), budget stays spent until page-painted.
    const gen2ReadyOnly = reduceMobileWebShellSession(reclaimedGen2.session, {
      type: 'page-ready'
    })
    expect(gen2ReadyOnly.session.autoRemountedOnce).toBe(true)
    const crashBeforePaint = reduceMobileWebShellSession(gen2ReadyOnly.session, {
      type: 'shell-failed',
      reason: 'render-process-gone',
      reclaimed: false
    })
    expect(crashBeforePaint.effects).toEqual([])
    expect(crashBeforePaint.session.state).toEqual({
      kind: 'failed',
      reason: 'render-process-gone',
      retriedOnce: false,
      buildId: 'build-a',
      preserveCacheOnRetry: true
    })

    // 5. Healthy page-painted refills the 1-auto-remount allowance for the next foreground recovery round,
    // while preventing an infinite paint -> page-fault loop within the same foreground round.
    const gen2Painted = reduceMobileWebShellSession(gen2ReadyOnly.session, {
      type: 'page-painted'
    })
    expect(gen2Painted.session.autoRemountedOnce).toBe(false)

    const firstFault = reduceMobileWebShellSession(gen2Painted.session, {
      type: 'shell-failed',
      reason: 'page-fault',
      detail: 'TypeError: boom'
    })
    expect(firstFault.effects).toEqual([{ kind: 'remount' }])
    const faultGen3 = reduceMobileWebShellSession(firstFault.session, {
      type: 'remounted',
      flow: firstFault.session.flow,
      sessionId: 'session-4'
    })
    const faultGen3Painted = reduceMobileWebShellSession(faultGen3.session, {
      type: 'page-painted'
    })
    const repeatSameRoundFault = reduceMobileWebShellSession(faultGen3Painted.session, {
      type: 'shell-failed',
      reason: 'page-fault',
      detail: 'TypeError: boom'
    })
    expect(repeatSameRoundFault.effects).toEqual([])
    expect(repeatSameRoundFault.session.state.kind).toBe('failed')

    // After a new foreground round (app-resumed on a healthy painted page), 1 auto-remount is available again.
    const nextForegroundRound = reduceMobileWebShellSession(faultGen3Painted.session, {
      type: 'app-resumed'
    })
    const nextRoundFault = reduceMobileWebShellSession(nextForegroundRound.session, {
      type: 'shell-failed',
      reason: 'page-fault',
      detail: 'TypeError: transient'
    })
    expect(nextRoundFault.effects).toEqual([{ kind: 'remount' }])
  })
})

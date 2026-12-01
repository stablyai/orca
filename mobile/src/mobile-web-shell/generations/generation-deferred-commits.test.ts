import { describe, expect, it } from 'vitest'
import { createDeferredCommits } from './generation-deferred-commits'
import type { StagedGeneration } from './generation-store'
import { BridgePageReaders } from '../host-bridge/bridge-page-readers'
import { BRIDGE_APP_RESUMED_FRAME } from '../bridge/page-lifecycle/bridge-app-resumed'
import {
  createMobileWebShellSession,
  reduceMobileWebShellSession
} from '../session/mobile-web-shell-session'
import type {
  CachedGeneration,
  MobileWebShellGates,
  MobileWebShellManifestFacts
} from '../session/mobile-web-shell-session-contract'
import type { MobileWebPageRoute } from '../routing/page-route-policy'
import { MOBILE_WEB_BUNDLE_CAPABILITY } from '../../../../src/shared/mobile-web-bundle/mobile-web-bundle-capability'

const HOST_KEY = 'host-key-1'

function staged(buildId: string): StagedGeneration {
  return {
    hostKey: HOST_KEY,
    buildId,
    directory: `file:///cache/${HOST_KEY}/tmp/${buildId}`,
    manifest: {
      schemaVersion: 1,
      buildId,
      runtimeProtocolVersion: 1,
      minCompatibleRuntimeProtocolVersion: 1,
      pageVersion: 4,
      totalBytes: 100,
      entrypoint: 'index.html',
      assets: []
    }
  }
}

const ROUTES: MobileWebPageRoute[] = [{ pathname: '/h/[hostId]', grants: [] }]

const COMPAT = {
  schemaVersion: 1,
  runtimeProtocolVersion: 1,
  minCompatibleRuntimeProtocolVersion: 1,
  pageVersion: 4
}

const CACHED: CachedGeneration = {
  buildId: 'build-old',
  directory: '/cache/host-1/generations/build-old',
  totalBytes: 100,
  routes: ROUTES,
  compat: COMPAT
}

const MANIFEST: MobileWebShellManifestFacts = {
  ...COMPAT,
  buildId: 'build-old',
  totalBytes: 100,
  totalAssets: 1,
  routes: ROUTES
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

describe('deferred generation swap invariants', () => {
  it('swaps synchronous legacy readers once after confirmation without recursing, and aborts when any reader is unsafe', () => {
    const deferred = createDeferredCommits()
    deferred.defer(staged('build-new'))

    let round = 0
    const swaps: string[] = []
    const readers: { answer: (r: number) => void }[] = []
    const askAgain = (): number => {
      round += 1
      const current = round
      for (const entry of readers) {
        entry.answer(current)
      }
      return current
    }

    const legacyPage = new BridgePageReaders(undefined, true, () => {})
    legacyPage.ready({ v: 1, type: 'ready' })

    let busy = true
    const holdA = deferred.hold(HOST_KEY, {
      swap: () => swaps.push('A'),
      askAgain,
      latestRound: () => round
    })
    const holdB = deferred.hold(HOST_KEY, {
      swap: () => swaps.push('B'),
      askAgain,
      latestRound: () => round
    })
    const deliver = (hold: typeof holdA, isBusy: () => boolean) => (currentRound: number) => {
      const sent: unknown[] = []
      legacyPage.deliverAppFrame(
        { type: BRIDGE_APP_RESUMED_FRAME, round: currentRound },
        true,
        (msg) => sent.push(msg),
        (r) => hold.answer(r, !isBusy())
      )
      expect(sent).toEqual([])
    }
    readers.push({ answer: deliver(holdA, () => false) })
    readers.push({ answer: deliver(holdB, () => busy) })

    // Busy legacy page blocks the swap.
    askAgain()
    expect(swaps).toEqual([])

    // Once idle, one resume round confirms and swaps both readers exactly once.
    busy = false
    askAgain()
    expect(swaps).toEqual(['A', 'B'])
    expect(round).toBe(3)
  })

  it('confirms a modern reader when staging finishes after resume and honors a mid-typing veto', () => {
    const deferred = createDeferredCommits()
    let round = 1
    let confirmCalls = 0
    let swaps = 0
    const hold = deferred.hold(HOST_KEY, {
      swap: () => {
        swaps += 1
      },
      askAgain: () => {
        confirmCalls += 1
        round += 1
        return round
      },
      latestRound: () => round
    })

    // Reader answered safe during resume round 1 before the background fetch finished.
    hold.answer(1, true)
    deferred.defer(staged('build-2'))
    expect(confirmCalls).toBe(1)
    expect(swaps).toBe(0)

    // User started typing before confirming round 2 answered: veto aborts the swap.
    hold.answer(2, false)
    expect(swaps).toBe(0)

    // On a later resume round 3, confirming round 4 answers safe and swaps.
    round = 3
    hold.answer(3, true)
    expect(confirmCalls).toBe(2)
    expect(swaps).toBe(0)
    hold.answer(4, true)
    expect(swaps).toBe(1)
  })

  it('keeps a failed build refused across empty commitUnread flushes until reset', async () => {
    const deferred = createDeferredCommits()
    deferred.defer(staged('build-bad'))
    await deferred.commitUnread(
      HOST_KEY,
      () => Promise.reject(new Error('disk full')),
      async () => {}
    )
    // A subsequent open with no waiting stage must not clear the refusal.
    await deferred.commitUnread(
      HOST_KEY,
      async () => {},
      async () => {}
    )
    expect(await deferred.claim(HOST_KEY, 'build-bad')).toBeNull()

    // Clearing the host cache resets the refusal.
    deferred.drop(HOST_KEY, true)
    const release = await deferred.claim(HOST_KEY, 'build-bad')
    expect(release).not.toBeNull()
    release?.()
  })
})

describe('reconnect manifest-first recovery invariants', () => {
  it('checks the manifest first on Reconnect, downloads on build change, and skips download when buildId matches', () => {
    const started = reduceMobileWebShellSession(createMobileWebShellSession('/h/host-1'), {
      type: 'gates-changed',
      gates: gates()
    })
    const checked = reduceMobileWebShellSession(started.session, {
      type: 'cache-read',
      flow: started.session.flow,
      generation: CACHED,
      manifestFirst: true
    })
    expect(checked.effects).toEqual([{ kind: 'read-manifest' }])

    // Matching buildId reopens cached generation with zero download.
    const sameBuild = reduceMobileWebShellSession(checked.session, {
      type: 'manifest-read',
      flow: checked.session.flow,
      manifest: MANIFEST
    })
    expect(sameBuild.effects.map((effect) => effect.kind)).toEqual(['open-generation'])

    // Changed buildId downloads the new bundle directly instead of opening stale cache.
    const newerBuild = reduceMobileWebShellSession(checked.session, {
      type: 'manifest-read',
      flow: checked.session.flow,
      manifest: { ...MANIFEST, buildId: 'build-new' }
    })
    expect(newerBuild.effects).toEqual([{ kind: 'download' }])
  })

  it('waits while a reconnect dial is still connecting and falls back to intact cache if it settles offline', () => {
    const dialling = reduceMobileWebShellSession(createMobileWebShellSession('/h/host-1'), {
      type: 'gates-changed',
      gates: gates({ reachability: 'connecting' })
    })
    const waiting = reduceMobileWebShellSession(dialling.session, {
      type: 'cache-read',
      flow: dialling.session.flow,
      generation: CACHED,
      manifestFirst: true
    })
    expect(waiting.session.state).toEqual({ kind: 'checking' })
    expect(waiting.effects).toEqual([])

    const retrying = reduceMobileWebShellSession(waiting.session, {
      type: 'gates-changed',
      gates: gates({ reachability: 'unreachable', retrying: true })
    })
    const stillWaiting = reduceMobileWebShellSession(retrying.session, {
      type: 'cache-read',
      flow: retrying.session.flow,
      generation: CACHED,
      manifestFirst: true
    })
    expect(stillWaiting.session.state).toEqual({ kind: 'checking' })
    expect(stillWaiting.effects).toEqual([])

    const offline = reduceMobileWebShellSession(stillWaiting.session, {
      type: 'gates-changed',
      gates: gates({ reachability: 'unreachable', retrying: false })
    })
    const fallback = reduceMobileWebShellSession(offline.session, {
      type: 'cache-read',
      flow: offline.session.flow,
      generation: CACHED,
      manifestFirst: true
    })
    expect(fallback.effects.map((effect) => effect.kind)).toEqual(['open-generation'])
  })
})

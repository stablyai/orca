import { describe, expect, it } from 'vitest'
import { shellSessionStepLines, EMPTY_SHELL_LOG_TRACE } from '../diagnostics/shell-lifecycle-log'
import { createMobileWebShellSession } from './mobile-web-shell-session'
import type { MobileWebShellSessionEvent } from './mobile-web-shell-session-contract'
import {
  activateCache,
  BUILD_A,
  BUILD_B,
  BUILD_C,
  BUNDLE,
  cachedGeneration,
  drive,
  failCheck,
  LOST,
  manifestFacts,
  OFFLINE,
  OPEN,
  OPEN_AGAIN,
  readyWithCheck,
  recordsOf,
  ROUTE,
  SAVE_FAILED,
  TRANSPORT,
  type Driver
} from './mobile-web-shell-update-check.test-support'

function offerB(driver: Driver): number {
  const check = driver.checkId()
  driver.send({ type: 'manifest-read', check, manifest: manifestFacts(BUILD_B) })
  return check
}

function bundleFailed(): Driver {
  const driver = readyWithCheck()
  const check = offerB(driver)
  driver.send({ type: 'download-failed', check, cause: BUNDLE })
  return driver
}

describe('background check outcomes', () => {
  it('T-R1: a resume read that was never sent shows nothing and records not-sent', () => {
    const driver = readyWithCheck()
    driver.effects.length = 0
    failCheck(driver, TRANSPORT)
    expect(driver.session.notice).toBeNull()
    expect(driver.session.state.kind).toBe('ready')
    expect(recordsOf(driver.effects)).toEqual([
      expect.objectContaining({
        reason: 'not-sent',
        outcome: 'opened-cached',
        offeredBuildId: null
      })
    ])
  })

  it('T-R2: real bundle failures show the notice', () => {
    for (const cause of [
      BUNDLE,
      { reason: 'host-refused', hostCode: 'mobile_web_bundle_unavailable' } as const
    ]) {
      const driver = readyWithCheck()
      failCheck(driver, cause)
      expect(driver.session.notice).toEqual({ id: 1, dismissed: false })
    }
  })

  it('T-R2c: only proof that the page is current clears it', () => {
    const sameBuild = bundleFailed()
    sameBuild.send({ type: 'app-resumed' })
    sameBuild.send({
      type: 'manifest-read',
      check: sameBuild.checkId(),
      manifest: manifestFacts(BUILD_A)
    })
    expect(sameBuild.session.notice).toBeNull()

    const staged = bundleFailed()
    staged.send({ type: 'app-resumed' })
    const check = offerB(staged)
    staged.send({ type: 'update-staged', check, buildId: BUILD_B })
    expect(staged.session.notice).toBeNull()

    const already = bundleFailed()
    already.send({ type: 'app-resumed' })
    const claimCheck = offerB(already)
    already.send({ type: 'update-claim', check: claimCheck, result: 'already-staged' })
    expect(already.session.notice).toBeNull()

    const swapped = bundleFailed()
    swapped.send({ type: 'update-swap' })
    swapped.send({
      type: 'cache-read',
      flow: swapped.session.flow,
      generation: null,
      resolution: 'resolved',
      incident: null
    })
    swapped.send({
      type: 'manifest-read',
      flow: swapped.session.flow,
      manifest: manifestFacts(BUILD_C)
    })
    expect(swapped.session.notice).not.toBeNull()
    swapped.send({ type: 'download-staged', flow: swapped.session.flow })
    activateDownload(swapped, BUILD_C)
    expect(swapped.session.notice).toBeNull()
  })

  it('T-R2c (cold): a cold manifest confirming the cached build clears', () => {
    const driver = bundleFailed()
    driver.send({ type: 'retry-pressed' })
    // Cached bytes this shell cannot run send the flow to the manifest first.
    driver.send({
      type: 'cache-read',
      flow: driver.session.flow,
      generation: {
        ...cachedGeneration(),
        compat: { ...cachedGeneration().compat, pageVersion: 0 }
      },
      resolution: 'resolved',
      incident: null
    })
    expect(driver.session.notice).not.toBeNull()
    driver.send({
      type: 'manifest-read',
      flow: driver.session.flow,
      manifest: manifestFacts(BUILD_A)
    })
    expect(driver.session.notice).toBeNull()
  })

  it('T-R2n-1: flow entry, retry, layout restart and the cold transport fallback keep the episode', () => {
    const retried = bundleFailed()
    retried.send({ type: 'retry-pressed' })
    expect(retried.session.notice).toEqual({ id: 1, dismissed: false })

    const laidOut = bundleFailed()
    laidOut.send({ type: 'layout-changed', wide: true })
    expect(laidOut.session.notice).toEqual({ id: 1, dismissed: false })

    const swapped = bundleFailed()
    swapped.send({ type: 'update-swap' })
    expect(swapped.session.notice).toEqual({ id: 1, dismissed: false })

    const coldTransport = bundleFailed()
    coldTransport.send({ type: 'update-swap' })
    coldTransport.send({
      type: 'cache-read',
      flow: coldTransport.session.flow,
      generation: {
        ...cachedGeneration(),
        compat: { ...cachedGeneration().compat, pageVersion: 0 }
      },
      resolution: 'resolved',
      incident: null
    })
    coldTransport.send({ type: 'download-failed', flow: coldTransport.session.flow, cause: LOST })
    expect(coldTransport.session.notice).toEqual({ id: 1, dismissed: false })
  })

  it('T-R2n-2: transport, blocked, refused, another staged build, bundle failure and cache activation never clear', () => {
    const transport = bundleFailed()
    transport.send({ type: 'app-resumed' })
    failCheck(transport, LOST)
    expect(transport.session.notice).not.toBeNull()

    const blocked = bundleFailed()
    blocked.send({ type: 'app-resumed' })
    blocked.send({
      type: 'manifest-read',
      check: blocked.checkId(),
      manifest: manifestFacts(BUILD_A, true)
    })
    expect(blocked.session.notice).not.toBeNull()

    const refused = bundleFailed()
    refused.send({ type: 'app-resumed' })
    refused.send({ type: 'update-claim', check: offerB(refused), result: 'refused' })
    expect(refused.session.notice).not.toBeNull()

    const other = bundleFailed()
    other.send({ type: 'app-resumed' })
    other.send({ type: 'update-staged', check: offerB(other), buildId: BUILD_C })
    expect(other.session.notice).not.toBeNull()

    const cacheOpen = bundleFailed()
    cacheOpen.send({ type: 'retry-pressed' })
    cacheOpen.send({
      type: 'cache-read',
      flow: cacheOpen.session.flow,
      generation: cachedGeneration(),
      resolution: 'resolved',
      incident: null
    })
    activateCache(cacheOpen)
    expect(cacheOpen.session.notice).not.toBeNull()
  })

  it('T-D26a-1: a failed resume manifest names no offer, not an earlier flow’s', () => {
    const driver = readyWithCheck()
    driver.session = { ...driver.session, requestedBuildId: BUILD_C }
    driver.effects.length = 0
    failCheck(driver, BUNDLE)
    expect(recordsOf(driver.effects)[0]?.offeredBuildId).toBeNull()
  })

  it('T-D26a-2: a failed stage names the check’s offer', () => {
    const driver = readyWithCheck()
    const check = offerB(driver)
    driver.effects.length = 0
    driver.send({ type: 'download-failed', check, cause: SAVE_FAILED })
    expect(recordsOf(driver.effects)[0]?.offeredBuildId).toBe(BUILD_B)
  })
})

function activateDownload(driver: Driver, buildId: string): void {
  driver.send({
    type: 'activated',
    flow: driver.session.flow,
    generationDirectory: cachedGeneration(buildId).directory,
    sessionId: 'page-download',
    buildId,
    totalBytes: 10,
    elapsedMs: 1
  })
}

describe('fencing and remount', () => {
  it('T-R3a: a remount after the read keeps its reply', () => {
    const driver = readyWithCheck()
    const check = driver.checkId()
    driver.send({ type: 'remounted', flow: driver.session.flow, sessionId: 'page-2' })
    driver.send({ type: 'manifest-read', check, manifest: manifestFacts(BUILD_B) })
    expect(driver.effects).toContainEqual({ kind: 'stage-update', check })
  })

  it('T-R3b: a remount before the resume leaves the resume its own read', () => {
    const driver = readyWithCheck()
    driver.send({
      type: 'manifest-read',
      check: driver.checkId(),
      manifest: manifestFacts(BUILD_A)
    })
    driver.send({ type: 'remounted', flow: driver.session.flow, sessionId: 'page-2' })
    const reads = driver.reads()
    driver.send({ type: 'app-resumed' })
    expect(driver.reads()).toBe(reads + 1)
  })

  it('T-R3c: a remount during the stage accepts its staged build', () => {
    const driver = bundleFailed()
    driver.send({ type: 'app-resumed' })
    const check = offerB(driver)
    driver.send({ type: 'remounted', flow: driver.session.flow, sessionId: 'page-2' })
    driver.send({ type: 'update-staged', check, buildId: BUILD_B })
    expect(driver.session.notice).toBeNull()
  })

  it('T-R4: a newer check fences an earlier check’s late failure', () => {
    const driver = readyWithCheck()
    const first = driver.checkId()
    driver.send({ type: 'manifest-read', check: first, manifest: manifestFacts(BUILD_A) })
    driver.send({ type: 'app-resumed' })
    driver.send({ type: 'download-failed', check: first, cause: BUNDLE })
    expect(driver.session.notice).toBeNull()
    expect(driver.session.updateCheck?.id).toBe(first + 1)
  })

  it('T-R4b: a replaced document drops the check and its late results', () => {
    const driver = readyWithCheck()
    const check = driver.checkId()
    driver.send({ type: 'update-swap' })
    expect(driver.session.updateCheck).toBeNull()
    driver.send({ type: 'download-failed', check, cause: BUNDLE })
    expect(driver.session.notice).toBeNull()
  })

  it('T-D26b: the lifecycle log skips exactly what the reducer rejects', () => {
    const driver = readyWithCheck()
    const before = driver.session
    const stale: MobileWebShellSessionEvent = {
      type: 'download-failed',
      check: driver.checkId() + 5,
      cause: BUNDLE
    }
    const staleFlow: MobileWebShellSessionEvent = {
      type: 'download-failed',
      flow: before.flow + 5,
      cause: BUNDLE
    }
    expect(shellSessionStepLines(before, stale, before, EMPTY_SHELL_LOG_TRACE)).toEqual([])
    expect(shellSessionStepLines(before, staleFlow, before, EMPTY_SHELL_LOG_TRACE)).toEqual([])
    const live: MobileWebShellSessionEvent = { ...stale, check: driver.checkId() }
    expect(shellSessionStepLines(before, live, before, EMPTY_SHELL_LOG_TRACE)).toHaveLength(1)
  })
})

describe('notice episodes', () => {
  it('T-R5a: a change of cause keeps the episode and its dismissal', () => {
    const driver = bundleFailed()
    driver.send({ type: 'notice-dismissed', id: 1 })
    driver.send({ type: 'app-resumed' })
    driver.send({ type: 'download-failed', check: offerB(driver), cause: SAVE_FAILED })
    expect(driver.session.notice).toEqual({ id: 1, dismissed: true })
  })

  it('T-R5c: a stale dismissal does nothing', () => {
    const driver = bundleFailed()
    driver.send({ type: 'notice-dismissed', id: 7 })
    expect(driver.session.notice).toEqual({ id: 1, dismissed: false })
  })

  it('T-R5d: resolve, then a new failure, is a new episode', () => {
    const driver = bundleFailed()
    driver.send({ type: 'notice-dismissed', id: 1 })
    driver.send({ type: 'app-resumed' })
    driver.send({
      type: 'manifest-read',
      check: driver.checkId(),
      manifest: manifestFacts(BUILD_A)
    })
    driver.send({ type: 'app-resumed' })
    failCheck(driver, BUNDLE)
    expect(driver.session.notice).toEqual({ id: 2, dismissed: false })
  })

  it('T-D21b: a layout restart keeps notice, noticeSeq and checkSeq', () => {
    const driver = bundleFailed()
    const { checkSeq, noticeSeq, notice } = driver.session
    driver.send({ type: 'layout-changed', wide: true })
    expect(driver.session).toMatchObject({ checkSeq, noticeSeq, notice })
  })
})

describe('one emission point for follow-up and re-arm', () => {
  it('T-F6a / T-D23e: a pre-send loss then an open edge reads exactly once; repeats with no events read nothing', () => {
    const driver = readyWithCheck()
    failCheck(driver, TRANSPORT)
    expect(driver.session.resumeCheckDue).toBe(true)
    const reads = driver.reads()
    driver.send({ type: 'gates-changed', gates: OPEN_AGAIN })
    expect(driver.reads()).toBe(reads + 1)
    // The re-armed read fails pre-send again: owed once more, and nothing reads until an external event.
    failCheck(driver, TRANSPORT)
    expect(driver.session.updateCheck).toBeNull()
    expect(driver.session.resumeCheckDue).toBe(true)
    for (let index = 0; index < 4; index += 1) {
      driver.send({ type: 'page-painted' })
      driver.send({ type: 'notice-dismissed', id: 9 })
    }
    expect(driver.reads()).toBe(reads + 1)
  })

  it('T-F6b: an edge during the failing read re-reads when the failure lands', () => {
    const driver = readyWithCheck()
    driver.send({ type: 'gates-changed', gates: OFFLINE })
    driver.send({ type: 'gates-changed', gates: OPEN })
    const reads = driver.reads()
    failCheck(driver, TRANSPORT)
    expect(driver.reads()).toBe(reads + 1)
    expect(driver.session.resumeCheckDue).toBe(false)
  })

  it('T-F6c: a re-armed read that fails again waits for another edge', () => {
    const driver = readyWithCheck()
    driver.send({ type: 'gates-changed', gates: OFFLINE })
    driver.send({ type: 'gates-changed', gates: OPEN })
    failCheck(driver, TRANSPORT)
    const reads = driver.reads()
    failCheck(driver, TRANSPORT)
    expect(driver.reads()).toBe(reads)
    expect(driver.session.resumeCheckDue).toBe(true)
  })

  it('T-F6d: a bundle failure with an edge pending does not re-arm', () => {
    const driver = readyWithCheck()
    driver.send({ type: 'gates-changed', gates: OFFLINE })
    driver.send({ type: 'gates-changed', gates: OPEN })
    const reads = driver.reads()
    failCheck(driver, BUNDLE)
    expect(driver.reads()).toBe(reads)
    expect(driver.session.resumeCheckDue).toBe(false)
  })

  it('T-D32a (i): issue; resume; edge; transport fail → one read now', () => {
    const driver = readyWithCheck()
    driver.send({ type: 'app-resumed' })
    driver.send({ type: 'gates-changed', gates: OFFLINE })
    driver.send({ type: 'gates-changed', gates: OPEN })
    const reads = driver.reads()
    failCheck(driver, TRANSPORT)
    expect(driver.reads()).toBe(reads + 1)
  })

  it('T-D32b (ii): issue; edge; resume; bundle fail → one read now', () => {
    const driver = readyWithCheck()
    driver.send({ type: 'gates-changed', gates: OFFLINE })
    driver.send({ type: 'gates-changed', gates: OPEN })
    driver.send({ type: 'app-resumed' })
    const reads = driver.reads()
    failCheck(driver, BUNDLE)
    expect(driver.reads()).toBe(reads + 1)
  })

  it('T-D32c (iii) / T-D23c: issue; resume; non-open; transport fail → due, then one read', () => {
    const driver = readyWithCheck()
    driver.send({ type: 'app-resumed' })
    driver.send({ type: 'gates-changed', gates: OFFLINE })
    const reads = driver.reads()
    failCheck(driver, TRANSPORT)
    expect(driver.reads()).toBe(reads)
    expect(driver.session.resumeCheckDue).toBe(true)
    driver.send({ type: 'gates-changed', gates: OPEN })
    expect(driver.reads()).toBe(reads + 1)
    expect(driver.session.resumeCheckDue).toBe(false)
  })

  it('T-D32c: a resume with gates not open keeps due for the next open verdict', () => {
    const driver = readyWithCheck()
    driver.send({
      type: 'manifest-read',
      check: driver.checkId(),
      manifest: manifestFacts(BUILD_A)
    })
    driver.send({ type: 'gates-changed', gates: OFFLINE })
    const reads = driver.reads()
    driver.send({ type: 'app-resumed' })
    expect(driver.session.resumeCheckDue).toBe(true)
    expect(driver.reads()).toBe(reads)
    driver.send({ type: 'gates-changed', gates: OPEN })
    expect(driver.reads()).toBe(reads + 1)
  })

  it('T-D32d (iv): repeated transport failures with no events → zero reads, due once', () => {
    const driver = readyWithCheck()
    const reads = driver.reads()
    failCheck(driver, LOST)
    expect(driver.reads()).toBe(reads)
    expect(driver.session.resumeCheckDue).toBe(true)
  })

  it('T-D32e (v) / T-D33a: due, then a swap: due cleared and only the flow’s read', () => {
    const driver = readyWithCheck()
    failCheck(driver, LOST)
    driver.send({ type: 'update-swap' })
    expect(driver.session.resumeCheckDue).toBe(false)
    driver.send({
      type: 'cache-read',
      flow: driver.session.flow,
      generation: cachedGeneration(),
      resolution: 'resolved',
      incident: null
    })
    const reads = driver.reads()
    activateCache(driver, BUILD_A, 'page-2')
    expect(driver.reads()).toBe(reads + 1)
    expect(driver.session.resumeCheckDue).toBe(false)
  })

  it('T-D32f (vi): due, then a wall: due cleared; recovery reads once', () => {
    const driver = readyWithCheck()
    failCheck(driver, LOST)
    driver.send({ type: 'gates-changed', gates: { ...OPEN, hostCapabilities: [] } })
    expect(driver.session.state.kind).toBe('wall')
    expect(driver.session.resumeCheckDue).toBe(false)
    // Recovery: the host is fixed and Try again re-enters; the replacement reads exactly once.
    driver.send({ type: 'gates-changed', gates: OPEN })
    driver.send({ type: 'retry-pressed' })
    driver.send({
      type: 'cache-read',
      flow: driver.session.flow,
      generation: cachedGeneration(),
      resolution: 'resolved',
      incident: null
    })
    const reads = driver.reads()
    activateCache(driver, BUILD_A, 'page-2')
    expect(driver.session.state.kind).toBe('ready')
    expect(driver.reads()).toBe(reads + 1)
    expect(driver.session.resumeCheckDue).toBe(false)
    driver.send({
      type: 'manifest-read',
      check: driver.checkId(),
      manifest: manifestFacts(BUILD_A)
    })
    expect(driver.reads()).toBe(reads + 1)
  })

  it('T-D33b: a replacement whose gates never open reads nothing until they do', () => {
    const driver = readyWithCheck()
    driver.send({ type: 'gates-changed', gates: OFFLINE })
    driver.send({ type: 'update-swap' })
    driver.send({
      type: 'cache-read',
      flow: driver.session.flow,
      generation: cachedGeneration(),
      resolution: 'resolved',
      incident: null
    })
    activateCache(driver, BUILD_A, 'page-2')
    const reads = driver.reads()
    expect(driver.session.resumeCheckDue).toBe(false)
    driver.send({ type: 'gates-changed', gates: OPEN })
    expect(driver.reads()).toBe(reads + 1)
  })

  it('T-D23b: a resume during the read, then a same-build reply, reads one follow-up', () => {
    const driver = readyWithCheck()
    driver.send({ type: 'app-resumed' })
    expect(driver.session.resumeCheckDue).toBe(false)
    const reads = driver.reads()
    driver.send({
      type: 'manifest-read',
      check: driver.checkId(),
      manifest: manifestFacts(BUILD_A)
    })
    expect(driver.reads()).toBe(reads + 1)
  })

  it('T-D23d: an absorbed resume then an open, unreopened transport loss reads at once', () => {
    const driver = readyWithCheck()
    driver.send({ type: 'app-resumed' })
    const reads = driver.reads()
    failCheck(driver, TRANSPORT)
    expect(driver.reads()).toBe(reads + 1)
    expect(driver.session.resumeCheckDue).toBe(false)
  })

  it('T-D23a: I1–I4 and the read bound hold over seeded random orderings', () => {
    for (let seed = 1; seed <= 40; seed += 1) {
      let state = seed * 7919
      const next = (bound: number): number => {
        state = (state * 1103515245 + 12345) % 2147483648
        return state % bound
      }
      const driver = readyWithCheck()
      let external = 1
      let open = true
      for (let stepIndex = 0; stepIndex < 60; stepIndex += 1) {
        const before = driver.session
        const readsBefore = driver.reads()
        const choice = next(6)
        if (choice === 0) {
          driver.send({ type: 'app-resumed' })
          external += 1
        } else if (choice === 1) {
          const nextOpen: boolean = !open
          driver.send({ type: 'gates-changed', gates: nextOpen ? OPEN : OFFLINE })
          if (nextOpen) {
            external += 1
          }
          open = nextOpen
        } else if (before.updateCheck !== null) {
          const check = before.updateCheck.id
          const outcome = next(4)
          driver.send(
            outcome === 0
              ? { type: 'download-failed', check, cause: TRANSPORT }
              : outcome === 1
                ? { type: 'download-failed', check, cause: BUNDLE }
                : { type: 'manifest-read', check, manifest: manifestFacts(BUILD_A) }
          )
        }
        const after = driver.session
        // I1: never an owed read beside a check in flight.
        expect(after.updateCheck !== null && after.resumeCheckDue === true).toBe(false)
        // I2: one step emits at most one read.
        expect(driver.reads() - readsBefore).toBeLessThanOrEqual(1)
      }
      // I3: reads are bounded by external events, never by completions alone.
      expect(driver.reads()).toBeLessThanOrEqual(external)
    }
  })
})

describe('failed deferred commit incident', () => {
  const incident = { id: 4, failedBuildId: BUILD_B, cachedBuildId: BUILD_A }

  it('T-D22a / T-D31a: the cached page opening starts the episode and acknowledges once', () => {
    const driver = readyWithCheck({ incident })
    expect(driver.session.notice).toEqual({ id: 1, dismissed: false })
    expect(driver.session.commitIncident).toBeNull()
    expect(driver.effects.filter((effect) => effect.kind === 'ack-commit-incident')).toEqual([
      { kind: 'ack-commit-incident', id: 4 }
    ])
    expect(recordsOf(driver.effects)).toEqual([])
  })

  it('T-D22b: gates not open still start the episode once the page is ready', () => {
    const driver = readyWithCheck({ incident, gates: OFFLINE })
    expect(driver.session.state.kind).toBe('ready')
    expect(driver.session.notice).toEqual({ id: 1, dismissed: false })
  })

  it('T-D22c: a later refused claim records nothing and keeps the notice', () => {
    const driver = readyWithCheck({ incident })
    driver.send({
      type: 'manifest-read',
      check: driver.checkId(),
      manifest: manifestFacts(BUILD_B)
    })
    driver.effects.length = 0
    driver.send({
      type: 'update-claim',
      check: driver.session.updateCheck?.id ?? -1,
      result: 'refused'
    })
    expect(recordsOf(driver.effects)).toEqual([])
    expect(driver.session.notice).toEqual({ id: 1, dismissed: false })
  })

  it('T-D34b / T-D52a: a proven absent cache acknowledges with no episode', () => {
    const driver = drive()
    driver.send({ type: 'gates-changed', gates: OPEN })
    driver.send({
      type: 'cache-read',
      flow: driver.session.flow,
      generation: null,
      resolution: 'resolved',
      incident: { ...incident, cachedBuildId: null }
    })
    expect(driver.effects).toContainEqual({ kind: 'ack-commit-incident', id: 4 })
    expect(driver.session.notice).toBeNull()
    expect(driver.session.commitIncident).toBeNull()
  })

  it('T-D52b: a resolved read without an incident clears the held one', () => {
    const driver = drive()
    driver.send({ type: 'gates-changed', gates: OFFLINE })
    driver.session = { ...driver.session, commitIncident: incident }
    driver.send({
      type: 'cache-read',
      flow: driver.session.flow,
      generation: cachedGeneration(),
      resolution: 'resolved',
      incident: null
    })
    expect(driver.session.commitIncident).toBeNull()
  })

  it('T-D52c: an unresolved read leaves the held incident; a later resolved read replaces it', () => {
    const driver = drive()
    driver.send({ type: 'gates-changed', gates: OFFLINE })
    driver.session = { ...driver.session, commitIncident: incident }
    driver.send({
      type: 'cache-read',
      flow: driver.session.flow,
      generation: null,
      resolution: 'unresolved',
      incident: null
    })
    expect(driver.session.commitIncident).toBe(incident)
    driver.send({ type: 'retry-pressed' })
    const replaced = { ...incident, id: 5 }
    driver.send({
      type: 'cache-read',
      flow: driver.session.flow,
      generation: cachedGeneration(),
      resolution: 'resolved',
      incident: replaced
    })
    expect(driver.session.commitIncident).toEqual(replaced)
  })

  it('T-D52d / T-D46d: stale cache reads and activations neither replace nor acknowledge', () => {
    const driver = drive()
    driver.send({ type: 'gates-changed', gates: OPEN })
    const flow = driver.session.flow
    driver.send({ type: 'retry-pressed' })
    driver.send({ type: 'cache-read', flow, generation: null, resolution: 'resolved', incident })
    expect(driver.session.commitIncident).toBeNull()
    driver.send({
      type: 'activated',
      flow,
      generationDirectory: 'x',
      sessionId: 's',
      buildId: BUILD_A,
      totalBytes: 1,
      elapsedMs: 1
    })
    expect(driver.effects.some((effect) => effect.kind === 'ack-commit-incident')).toBe(false)
  })

  it('T-D46a: a cold manifest naming the saved build settles the incident with no banner', () => {
    const driver = drive()
    driver.send({ type: 'gates-changed', gates: OPEN })
    driver.send({
      type: 'cache-read',
      flow: driver.session.flow,
      generation: {
        ...cachedGeneration(),
        compat: { ...cachedGeneration().compat, pageVersion: 0 }
      },
      resolution: 'resolved',
      incident
    })
    driver.session = { ...driver.session, cached: cachedGeneration() }
    driver.send({
      type: 'manifest-read',
      flow: driver.session.flow,
      manifest: manifestFacts(BUILD_A)
    })
    expect(driver.effects).toContainEqual({ kind: 'ack-commit-incident', id: 4 })
    activateCache(driver)
    expect(driver.session.notice).toBeNull()
  })

  it('T-D46b / T-D43d: a cache activation that walls, or opens another build, keeps the incident pending', () => {
    const walled = drive()
    walled.send({ type: 'gates-changed', gates: OFFLINE })
    walled.send({
      type: 'cache-read',
      flow: walled.session.flow,
      generation: cachedGeneration(),
      resolution: 'resolved',
      incident
    })
    walled.send({ type: 'gates-changed', gates: { ...OPEN, hostCapabilities: [] } })
    activateCache(walled)
    expect(walled.session.state.kind).not.toBe('ready')
    expect(walled.effects.some((effect) => effect.kind === 'ack-commit-incident')).toBe(false)

    const other = readyWithCheck({ incident: { ...incident, cachedBuildId: BUILD_C } })
    expect(other.session.notice).toBeNull()
    expect(other.session.commitIncident).not.toBeNull()
  })

  it('T-D46c: a judgement that re-enters keeps the incident for the next delivery', () => {
    const driver = drive()
    driver.send({ type: 'gates-changed', gates: { ...OPEN, statusReadable: false } })
    driver.session = {
      ...driver.session,
      commitIncident: incident,
      cached: cachedGeneration(),
      state: { kind: 'activating', source: 'cache' }
    }
    activateCache(driver)
    expect(driver.session.commitIncident).toBe(incident)
    expect(driver.effects.some((effect) => effect.kind === 'ack-commit-incident')).toBe(false)
  })

  it('UI-4: a same-build check during cache activation settles the held incident, so the activation raises no banner', () => {
    const driver = readyWithCheck()
    const check = driver.checkId()
    driver.session = {
      ...driver.session,
      state: { kind: 'activating', source: 'cache' },
      cached: cachedGeneration(),
      commitIncident: incident,
      notice: null
    }
    driver.effects.length = 0
    driver.send({ type: 'manifest-read', check, manifest: manifestFacts(BUILD_A) })
    expect(driver.session.commitIncident).toBeNull()
    expect(driver.effects).toContainEqual({ kind: 'ack-commit-incident', id: 4 })
    activateCache(driver)
    expect(driver.session.state.kind).toBe('ready')
    expect(driver.session.notice).toBeNull()
  })

  it('UI-4: a same-build check for another saved build leaves the incident held', () => {
    const driver = readyWithCheck()
    driver.session = { ...driver.session, commitIncident: { ...incident, cachedBuildId: BUILD_C } }
    driver.send({
      type: 'manifest-read',
      check: driver.checkId(),
      manifest: manifestFacts(BUILD_A)
    })
    expect(driver.session.commitIncident).not.toBeNull()
  })

  it('a downloaded activation clears the notice and acknowledges a held incident', () => {
    const driver = drive()
    driver.send({ type: 'gates-changed', gates: OPEN })
    driver.send({
      type: 'cache-read',
      flow: driver.session.flow,
      generation: null,
      resolution: 'resolved',
      incident
    })
    driver.session = { ...driver.session, notice: { id: 3, dismissed: false }, noticeSeq: 3 }
    driver.send({
      type: 'manifest-read',
      flow: driver.session.flow,
      manifest: manifestFacts(BUILD_C)
    })
    driver.send({ type: 'download-staged', flow: driver.session.flow })
    activateDownload(driver, BUILD_C)
    expect(driver.session.notice).toBeNull()
    expect(driver.session.commitIncident).toBeNull()
    expect(driver.effects).toContainEqual({ kind: 'ack-commit-incident', id: 4 })
  })
})

describe('cold fallback', () => {
  it('T-cold: transport opens the cache keeping the episode; a bundle refusal starts one', () => {
    const transport = drive()
    transport.send({ type: 'gates-changed', gates: OPEN })
    transport.send({
      type: 'cache-read',
      flow: transport.session.flow,
      generation: {
        ...cachedGeneration(),
        compat: { ...cachedGeneration().compat, pageVersion: 0 }
      },
      resolution: 'resolved',
      incident: null
    })
    transport.session = { ...transport.session, cached: cachedGeneration() }
    transport.send({ type: 'download-failed', flow: transport.session.flow, cause: TRANSPORT })
    expect(transport.session.state).toEqual({ kind: 'activating', source: 'cache' })
    expect(transport.session.notice).toBeNull()

    const bundle = drive()
    bundle.send({ type: 'gates-changed', gates: OPEN })
    bundle.send({
      type: 'cache-read',
      flow: bundle.session.flow,
      generation: {
        ...cachedGeneration(),
        compat: { ...cachedGeneration().compat, pageVersion: 0 }
      },
      resolution: 'resolved',
      incident: null
    })
    bundle.session = { ...bundle.session, cached: cachedGeneration() }
    bundle.send({ type: 'download-failed', flow: bundle.session.flow, cause: BUNDLE })
    expect(bundle.session.notice).toEqual({ id: 1, dismissed: false })
  })

  it('starts with no notice, no check and zeroed counters', () => {
    expect(createMobileWebShellSession(ROUTE)).toMatchObject({
      notice: null,
      noticeSeq: 0,
      updateCheck: null,
      checkSeq: 0,
      commitIncident: null
    })
  })
})

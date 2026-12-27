import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  atlas,
  blank,
  fakePane,
  ink,
  setupAtlasIntegrityFixture
} from './terminal-webgl-atlas-integrity-test-fixture'
import { createGlyphInkReader } from './terminal-webgl-atlas-ink-reader'
import { fakeKit, pageWithInk } from './terminal-webgl-atlas-test-canvas'
import { verifyPaneWebglAtlasIntegrity } from './terminal-webgl-atlas-integrity'
import { checkAtlasIntegrity, type GlyphInkReader } from './terminal-webgl-atlas-sampling'

// Guards #49289: atlas recovery bounds readbacks, clears, root scans and scheduled work.
const fixture = setupAtlasIntegrityFixture()
const { advanceServiceClock, deps, events, register, takeScheduledWake } = fixture
const traversal = () => ({ layoutVersion: undefined, cursors: [], startPage: 0 })
const throwingRead: GlyphInkReader = (_canvas, _rect, onReadIssued) => {
  onReadIssued()
  throw new Error('readback failed')
}

describe('terminal WebGL atlas work limits', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
  })

  it('counts unreadable and throwing reads and respects the read budget', () => {
    expect(checkAtlasIntegrity(atlas(), throwingRead, traversal(), 16)).toEqual({
      outcome: 'inconclusive',
      reads: 1
    })
    expect(checkAtlasIntegrity(atlas(), blank, traversal(), 0)).toEqual({
      outcome: 'inconclusive',
      reads: 0
    })
  })

  it('refuses resets past the per-atlas cap and charges failed clears', () => {
    const pane = fakePane(atlas())
    pane.addon.clearTextureAtlas.mockImplementation(() => {})
    register(true, [pane])
    for (let attempt = 0; attempt < 5; attempt++) {
      fixture.clock += 61_000
      verifyPaneWebglAtlasIntegrity(pane, 'reveal', deps(blank))
    }
    expect(pane.addon.clearTextureAtlas).toHaveBeenCalledTimes(3)
    expect(events.map((event) => event.outcome)).toEqual([
      'reset-failed',
      'reset-failed',
      'reset-failed',
      'refused',
      'refused'
    ])
  })

  it('refuses an eleventh clear across distinct atlases in the same renderer session', () => {
    const kit = fakeKit()
    const readback = vi.spyOn(kit.ctx, 'getImageData')
    const sharedDeps = deps(createGlyphInkReader(() => kit))
    const panes = Array.from({ length: 11 }, () => fakePane(atlas()))
    register(true, panes)

    for (const pane of panes.slice(0, 10)) {
      verifyPaneWebglAtlasIntegrity(pane, 'reveal', sharedDeps)
      expect(pane.addon.clearTextureAtlas).toHaveBeenCalledTimes(1)
      advanceServiceClock(50)
    }
    expect(readback).toHaveBeenCalledTimes(10)

    const last = panes[10]
    verifyPaneWebglAtlasIntegrity(last, 'reveal', sharedDeps)
    expect(readback).toHaveBeenCalledTimes(11)
    expect(events.at(-1)).toMatchObject({ outcome: 'refused' })
    expect(last.addon.clearTextureAtlas).not.toHaveBeenCalled()
    expect(last.refresh).not.toHaveBeenCalled()
  })

  it('does no owner discovery while the renderer-wide gate still denies the service', () => {
    const paneAtlas = atlas()
    const pane = fakePane(paneAtlas)
    const manager = register(true, [pane])
    const forEach = vi.spyOn(manager, 'forEachInternalPane')

    verifyPaneWebglAtlasIntegrity(pane, 'attach', deps(ink))
    verifyPaneWebglAtlasIntegrity(pane, 'reveal', deps(blank))
    forEach.mockClear()
    // Fire early: the gate still denies, so the service re-arms without scanning.
    const early = fixture.timers.shift()
    early?.callback()

    expect(forEach).not.toHaveBeenCalled()
    expect(fixture.timers).toHaveLength(1)
  })

  it('holds the rolling budget until the oldest physical readback expires', () => {
    const start = fixture.clock
    const readTimes: number[] = []
    const kit = fakeKit()
    const clearRect = kit.ctx.clearRect.bind(kit.ctx)
    vi.spyOn(kit.ctx, 'clearRect').mockImplementation((...args) => {
      if (readTimes.length === 0) {
        advanceServiceClock(4)
      }
      clearRect(...args)
    })
    const getImageData = kit.ctx.getImageData.bind(kit.ctx)
    vi.spyOn(kit.ctx, 'getImageData').mockImplementation((...args) => {
      readTimes.push(fixture.clock)
      const pixels = getImageData(...args)
      if (readTimes.length === 1) {
        advanceServiceClock(3)
      }
      return pixels
    })
    const sharedDeps = deps(createGlyphInkReader(() => kit))
    const atlases = Array.from({ length: 17 }, () => {
      const paneAtlas = atlas()
      paneAtlas.pages[0].canvas = pageWithInk(true)
      return paneAtlas
    })
    const panes = atlases.map((paneAtlas) => fakePane(paneAtlas))
    register(true, panes)

    verifyPaneWebglAtlasIntegrity(panes[0], 'reveal', sharedDeps)
    expect(readTimes).toEqual([start + 4])
    expect(fixture.state.lastAttemptAt).toBe(start)
    expect(fixture.state.atlases.get(atlases[0])?.completedAt).toBe(start + 7)
    for (const [index, pane] of panes.slice(1, 16).entries()) {
      advanceServiceClock(start + (index + 1) * 50 - fixture.clock)
      verifyPaneWebglAtlasIntegrity(pane, 'reveal', sharedDeps)
    }
    expect(readTimes).toHaveLength(16)

    advanceServiceClock(start + 1001 - fixture.clock)
    verifyPaneWebglAtlasIntegrity(panes[16], 'reveal', sharedDeps)
    expect(readTimes).toHaveLength(16)
    expect(fixture.state.pending.size).toBe(1)

    const wake = takeScheduledWake(3)
    advanceServiceClock(3)
    wake()
    expect(readTimes).toHaveLength(17)
    expect(readTimes.at(-1)).toBe(start + 1004)
    expect(fixture.state.pending.size).toBe(0)
    expect(fixture.state.serviceTimer).toBeNull()
  })
})

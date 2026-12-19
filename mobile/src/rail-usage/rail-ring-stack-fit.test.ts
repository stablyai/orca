import { describe, expect, it } from 'vitest'
import { duoRailFreeBand } from '../layout/duo-status-row'
import { getSideRailStrip } from '../layout/side-rail-strip'
import { railRingStackFit, type RailRingStackFit } from './rail-ring-stack-fit'

const base = {
  ring: 41,
  overhang: 5,
  gap: 12,
  minGap: 8,
  paddingTop: 12,
  paddingBottom: 16,
  peek: 12
}

/** Each ring's arc top and label bottom, as the column lays them out. */
function rings(fit: RailRingStackFit, count: number): { top: number; labelBottom: number }[] {
  return Array.from({ length: count }, (_, index) => {
    const top = base.paddingTop + index * (base.ring + fit.gap)
    return { top, labelBottom: top + base.ring + base.overhang }
  })
}

describe('railRingStackFit', () => {
  it('leaves a full gap between each percent label and the next ring', () => {
    const fit = railRingStackFit({ ...base, count: 5, room: 400 })
    expect(fit).toEqual({
      paddingTop: 12,
      clearGap: 12,
      gap: 17,
      paddingBottom: 21,
      scrollable: false,
      pitch: 58
    })
    const laid = rings(fit, 5)
    for (let index = 1; index < laid.length; index++) {
      expect(laid[index].top - laid[index - 1].labelBottom).toBe(12)
      expect(laid[index].top - laid[index - 1].top).toBe(fit.pitch)
    }
    // 12 + 5*46 + 4*12 + 16 = 306
    expect(laid[4].labelBottom + fit.paddingBottom - base.overhang).toBe(306)
  })

  it('tightens the gaps before scrolling, and never below the minimum', () => {
    // 12 + 5*46 + 4*9 + 2 = 280
    const fit = railRingStackFit({ ...base, count: 5, room: 280 })
    expect(fit).toEqual({
      paddingTop: 12,
      clearGap: 9,
      gap: 14,
      paddingBottom: 7,
      scrollable: false,
      pitch: 55
    })
    const laid = rings(fit, 5)
    expect(laid[1].top - laid[0].labelBottom).toBe(9)
    expect(laid[4].labelBottom + fit.paddingBottom - base.overhang).toBeLessThanOrEqual(280)
  })

  it('fills the full band and scrolls smoothly when rings do not fit, reserving end padding for the bottom fade', () => {
    const fit = railRingStackFit({ ...base, count: 5, room: 200 })
    expect(fit).toEqual({
      paddingTop: 12,
      clearGap: 8,
      gap: 13,
      paddingBottom: 17,
      scrollable: true,
      pitch: 54
    })
    const laid = rings(fit, 5)
    expect(laid[1].top - laid[0].labelBottom).toBe(8)
    // Scrolled to the end, the last percent finishes at or above the bottom fade.
    const contentEnd = laid[4].labelBottom + fit.paddingBottom - base.overhang
    expect(laid[4].labelBottom).toBeLessThanOrEqual(contentEnd - base.peek)
  })

  it('keeps even clear gaps with a leading Items button and tightens before scrolling', () => {
    // Natural fit: 12 + 41 + 5*46 + 5*12 + 16 = 359
    const natural = railRingStackFit({ ...base, count: 5, room: 400, leadingHeight: 41 })
    expect(natural).toEqual({
      paddingTop: 12,
      clearGap: 12,
      gap: 17,
      paddingBottom: 21,
      scrollable: false,
      pitch: 58
    })

    // Tightened fit on folded-split Duo: 12 + 41 + 5*46 + 5*9 + 2 = 330
    const tight = railRingStackFit({ ...base, count: 5, room: 330, leadingHeight: 41 })
    expect(tight).toEqual({
      paddingTop: 12,
      clearGap: 9,
      gap: 14,
      paddingBottom: 7,
      scrollable: false,
      pitch: 55
    })

    // Overflow: keeps full 41pt rings at minGap and scrolls across the full remaining band.
    const cut = railRingStackFit({ ...base, count: 5, room: 200, leadingHeight: 41 })
    expect(cut).toEqual({
      paddingTop: 12,
      clearGap: 8,
      gap: 13,
      paddingBottom: 17,
      scrollable: true,
      pitch: 54
    })
    expect(cut.diameter).toBeUndefined()

    // One ring has no gap. Room 50 cannot hold the 74pt natural stack, so the ring scales to minRing.
    const one = railRingStackFit({ ...base, count: 1, room: 50, minRing: 31 })
    expect(one.diameter).toBe(32)
    expect(one.scrollable).toBe(false)
    const oneOverhang = base.overhang * ((one.diameter ?? 0) / base.ring)
    const oneUsed =
      one.paddingTop + (one.diameter ?? 0) + oneOverhang + (one.paddingBottom - oneOverhang)
    expect(oneUsed).toBeLessThanOrEqual(50)
  })

  it('fits all 5 rings with Back and Items on folded Duo with 0 or 1 jump arrow and on unfolded Duo', () => {
    const cover = {
      windowWidth: 466,
      windowHeight: 678,
      insets: { top: 0, right: 84, bottom: 34, left: 0 },
      occlusions: [
        { x: 399.67, y: 29.33, width: 37, height: 37 },
        { x: 382, y: 0, width: 84, height: 174 }
      ]
    }
    const coverStrip = getSideRailStrip(cover)!
    const coverBand = duoRailFreeBand({
      ...cover,
      strip: coverStrip,
      composerTop: 600,
      backShown: true,
      visibleJumpButtons: 0
    })!
    const coverRoom =
      Math.min(coverBand.bottom, cover.windowHeight - coverStrip.bottom) -
      Math.max(coverBand.top, coverStrip.top)
    // 0 jump arrows: 5 rings + Items button (41 + 3 visual slack) fit at full 12pt spacing.
    const coverFit = railRingStackFit({
      ...base,
      minGap: 6,
      count: 5,
      room: coverRoom,
      leadingHeight: 44,
      tightenTop: true
    })
    expect(coverFit.scrollable).toBe(false)
    expect(coverFit.paddingTop).toBe(12)
    expect(coverFit.clearGap).toBe(12)

    // 1 jump arrow (↑): tightening top padding and gaps evenly fits all 5 rings without clipping.
    const oneArrowBand = duoRailFreeBand({
      ...cover,
      strip: coverStrip,
      composerTop: 600,
      backShown: true,
      visibleJumpButtons: 1
    })!
    const oneArrowRoom =
      Math.min(oneArrowBand.bottom, cover.windowHeight - coverStrip.bottom) -
      Math.max(oneArrowBand.top, coverStrip.top)
    const oneArrowFit = railRingStackFit({
      ...base,
      minGap: 6,
      count: 5,
      room: oneArrowRoom,
      leadingHeight: 44,
      tightenTop: true
    })
    expect(oneArrowFit.scrollable).toBe(false)
    expect(oneArrowFit.paddingTop).toBeGreaterThanOrEqual(6)
    expect(oneArrowFit.clearGap).toBeGreaterThanOrEqual(6)

    // 2 jump arrows (↑ and ↓): scrolls across the full band at full 41pt ring size.
    const twoArrowBand = duoRailFreeBand({
      ...cover,
      strip: coverStrip,
      composerTop: 600,
      backShown: true,
      visibleJumpButtons: 2
    })!
    const twoArrowRoom =
      Math.min(twoArrowBand.bottom, cover.windowHeight - coverStrip.bottom) -
      Math.max(twoArrowBand.top, coverStrip.top)
    const twoArrowFit = railRingStackFit({
      ...base,
      minGap: 6,
      count: 5,
      room: twoArrowRoom,
      leadingHeight: 44,
      tightenTop: true
    })
    expect(twoArrowFit.scrollable).toBe(true)
    expect(twoArrowFit.diameter).toBeUndefined()
    expect(twoArrowFit.clearGap).toBe(6)

    // Expanded Dynamic Island Live Activity + 1 jump arrow (owner repro): scrolls full-size rings across the full band.
    const liveActivityCover = {
      ...cover,
      occlusions: [
        { x: 399.67, y: 155, width: 37, height: 37 },
        { x: 382, y: 0, width: 84, height: 295 }
      ]
    }
    const liveStrip = getSideRailStrip(liveActivityCover)!
    const liveBand = duoRailFreeBand({
      ...liveActivityCover,
      strip: liveStrip,
      composerTop: 580,
      backShown: true,
      visibleJumpButtons: 1
    })!
    const liveRoom =
      Math.min(liveBand.bottom, liveActivityCover.windowHeight - liveStrip.bottom) -
      Math.max(liveBand.top, liveStrip.top)
    const liveFit = railRingStackFit({
      ...base,
      minGap: 6,
      peek: 8,
      count: 4,
      room: liveRoom,
      leadingHeight: 44,
      tightenTop: true
    })
    expect(liveFit.scrollable).toBe(true)
    expect(liveFit.diameter).toBeUndefined()
    expect(liveFit.paddingTop).toBe(6)
    expect(liveFit.clearGap).toBe(6)
    expect(liveFit.paddingBottom).toBe(8 + base.overhang)

    const inner = {
      windowWidth: 951,
      windowHeight: 669,
      insets: { top: 0, right: 84, bottom: 34, left: 0 },
      occlusions: [{ x: 867, y: 0, width: 84, height: 124 }]
    }
    const innerStrip = getSideRailStrip(inner)!
    const innerBand = duoRailFreeBand({
      ...inner,
      strip: innerStrip,
      composerTop: 585,
      backShown: false,
      visibleJumpButtons: 1
    })!
    const innerRoom =
      Math.min(innerBand.bottom, inner.windowHeight - innerStrip.bottom) -
      Math.max(innerBand.top, innerStrip.top)
    const innerFit = railRingStackFit({
      ...base,
      minGap: 6,
      count: 5,
      room: innerRoom,
      leadingHeight: 44
    })
    expect(innerFit.scrollable).toBe(false)
    expect(innerFit.clearGap).toBe(12)
  })
})

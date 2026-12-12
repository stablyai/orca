import { describe, expect, it } from 'vitest'
import { readCaptureViewport, type CaptureViewport, type WindowDipSize } from './cdp-capture-scale'
import {
  MAX_FULL_PAGE_EDGE_PX as MAX_CAPTURE_EDGE_PX,
  MAX_FULL_PAGE_PIXELS as MAX_CAPTURE_PIXELS,
  MAX_FULL_PAGE_TILES as MAX_CAPTURE_TILES,
  planCaptureTiles,
  type FullPageTilePlan as CaptureTilePlan
} from './cdp-full-page-screenshot'

function makeMetrics(
  w: number,
  h: number,
  opts?: {
    cw?: number
    ch?: number
    pageX?: number
    pageY?: number
    density?: number
    zoom?: number
  }
) {
  const density = opts?.density ?? 1
  const zoom = opts?.zoom ?? 1
  return {
    cssContentSize: { width: opts?.cw ?? w, height: opts?.ch ?? h },
    cssVisualViewport: {
      pageX: opts?.pageX ?? 0,
      pageY: opts?.pageY ?? 0,
      clientWidth: w,
      clientHeight: h,
      scale: 1,
      zoom
    },
    visualViewport: { clientWidth: w * density * zoom }
  }
}

function assertPlanInvariants(
  plan: CaptureTilePlan,
  viewport: CaptureViewport,
  w: number,
  h: number
) {
  const outW = plan.columns.reduce((sum, col) => sum + col.size, 0)
  const outH = plan.rows.reduce((sum, row) => sum + row.size, 0)
  expect(plan.columns.length * plan.rows.length).toBeLessThanOrEqual(MAX_CAPTURE_TILES)
  expect(outW).toBeGreaterThan(0)
  expect(outH).toBeGreaterThan(0)
  expect(outW).toBeLessThanOrEqual(MAX_CAPTURE_EDGE_PX)
  expect(outH).toBeLessThanOrEqual(MAX_CAPTURE_EDGE_PX)
  expect(outW * outH).toBeLessThanOrEqual(MAX_CAPTURE_PIXELS)

  for (const [spans, total, outTotal] of [
    [plan.columns, Math.ceil(w), outW],
    [plan.rows, Math.ceil(h), outH]
  ] as const) {
    let cursor = 0
    for (const span of spans) {
      expect(span.offset).toBe(cursor)
      expect(span.start).toBeGreaterThanOrEqual(0)
      expect(span.start + span.length).toBeLessThanOrEqual(total)
      cursor += span.size
    }
    expect(cursor).toBe(outTotal)
    const last = spans.at(-1)!
    expect(last.start + last.length).toBe(total)
  }

  if (viewport.surface) {
    const pxPerCss = viewport.pixelsPerCssPixel * (plan.scale / viewport.scale)
    for (const col of plan.columns) {
      expect(Math.floor(col.length * pxPerCss)).toBeLessThanOrEqual(viewport.surface.width)
    }
    for (const row of plan.rows) {
      expect(Math.floor(row.length * pxPerCss)).toBeLessThanOrEqual(viewport.surface.height)
    }
  }
}

describe('readCaptureViewport and planCaptureTiles', () => {
  it.each<
    [
      string,
      [number, number],
      number,
      number,
      WindowDipSize | null,
      boolean,
      [number, number],
      [number, number]
    ]
  >([
    [
      'tall oversized viewport (#63147)',
      [1000, 1600],
      1,
      1,
      { width: 2560, height: 1392 },
      true,
      [1000, 1392],
      [1, 2]
    ],
    [
      'wide oversized viewport',
      [3000, 900],
      1,
      1,
      { width: 1280, height: 1000 },
      true,
      [1280, 900],
      [3, 1]
    ],
    [
      '2D oversized viewport',
      [1600, 1200],
      1,
      1,
      { width: 900, height: 600 },
      true,
      [900, 600],
      [2, 3]
    ],
    [
      'inside-window viewport',
      [1000, 700],
      1,
      1,
      { width: 1280, height: 900 },
      false,
      [1000, 700],
      [1, 1]
    ],
    ['top-level window (null surface)', [1000, 1600], 1, 1, null, false, [1000, 1600], [1, 1]],
    [
      'HiDPI DSF=2 host with dpr=1 (DIPs multiplied by Chromium surfaceDensity)',
      [1000, 1600],
      1,
      2,
      { width: 900, height: 600 },
      true,
      [1800, 1200],
      [2, 3]
    ],
    [
      'fractional DSF=1.25 floored',
      [1000, 1600],
      1.25,
      1.25,
      { width: 900, height: 600 },
      true,
      [1125, 750],
      [2, 3]
    ]
  ])('%s', (_name, [w, h], dpr, density, winDipSize, exceeds, [sw, sh], grid) => {
    const viewport = readCaptureViewport(makeMetrics(w, h, { density }), dpr, winDipSize)!
    expect(viewport.viewportExceedsSurface).toBe(exceeds)
    expect(viewport.surface).toEqual({ width: sw, height: sh })
    const plan = planCaptureTiles(viewport.viewport, viewport)
    expect([plan.columns.length, plan.rows.length]).toEqual(grid)
    assertPlanInvariants(plan, viewport, w, h)
  })

  it('ignores zero, negative, and non-finite host window surfaces without hanging', () => {
    for (const invalid of [
      { width: 0, height: 0 },
      { width: 0, height: 800 },
      { width: -100, height: 600 },
      { width: Number.NaN, height: 600 },
      { width: Number.POSITIVE_INFINITY, height: 600 }
    ]) {
      const viewport = readCaptureViewport(makeMetrics(1000, 1600), 1, invalid)!
      expect(viewport.surface).toEqual({ width: 1000, height: 1600 })
      expect(viewport.viewportExceedsSurface).toBe(false)
      assertPlanInvariants(planCaptureTiles(viewport.viewport, viewport), viewport, 1000, 1600)
    }
  })

  it('preserves scroll origin and keeps rounded HiDPI plans within pixel and tile caps', () => {
    const scrolled = readCaptureViewport(
      makeMetrics(1000, 1600, { cw: 1000, ch: 4000, pageX: 120, pageY: 450 }),
      1,
      { width: 900, height: 600 }
    )!
    const scrolledPlan = planCaptureTiles(scrolled.viewport, scrolled)
    expect(scrolledPlan.originX).toBe(120)
    expect(scrolledPlan.originY).toBe(450)
    assertPlanInvariants(scrolledPlan, scrolled, 1000, 1600)

    // 3000x3000 @ DSF=2 has sqrt(32M) = 5792.62, which rounds to 5793x5793 (> 32M) without post-round shrinking.
    for (const [cw, ch, dpr] of [
      [3000, 3000, 1],
      [1000, 40_000, 2]
    ] as const) {
      const vp = readCaptureViewport(makeMetrics(1600, 1200, { cw, ch, density: 2 }), dpr, {
        width: 900,
        height: 600
      })!
      assertPlanInvariants(planCaptureTiles({ x: 0, y: 0, width: cw, height: ch }, vp), vp, cw, ch)
    }

    // Browser zoom scales visualViewport/cssVisualViewport, not host window DIPs.
    const zoomedOutInside = readCaptureViewport(
      makeMetrics(2000, 1400, { density: 1, zoom: 0.5 }),
      0.5,
      { width: 1280, height: 800 }
    )!
    expect(zoomedOutInside.surface).toEqual({ width: 1000, height: 700 })
    expect(zoomedOutInside.viewportExceedsSurface).toBe(false)

    const zoomedInOversized = readCaptureViewport(
      makeMetrics(500, 800, { density: 1, zoom: 2 }),
      2,
      { width: 1280, height: 800 }
    )!
    expect(zoomedInOversized.surface).toEqual({ width: 1000, height: 800 })
    expect(zoomedInOversized.viewportExceedsSurface).toBe(true)
  })
})

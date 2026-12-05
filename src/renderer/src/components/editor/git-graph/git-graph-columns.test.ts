import { describe, expect, it } from 'vitest'
import {
  applyGitGraphAutoFitColumn,
  buildGitGraphGridTemplate,
  computeGitGraphDetailsMaxWidth,
  computeGitGraphDividerGuideX,
  computeGitGraphMinWidth,
  getGitGraphColumnBounds,
  GIT_GRAPH_DEFAULT_LAYOUT,
  resetGitGraphColumn,
  resizeGitGraphColumn,
  resolveGitGraphColumnWidths
} from './git-graph-columns'
import { sanitizeGitGraphLayout } from './git-graph-layout-storage'
import { formatGitHistoryTimestampForWidth } from '@/components/right-sidebar/source-control/sync/git-history-format'

describe('git-graph-columns', () => {
  it('keeps default Date width at 100px, fills extra viewport space with fluid Message, and computes minWidth', () => {
    expect(GIT_GRAPH_DEFAULT_LAYOUT.date).toBe(100)
    expect(buildGitGraphGridTemplate(GIT_GRAPH_DEFAULT_LAYOUT)).toBe(
      '160px 132px minmax(200px,1fr) 120px 100px'
    )
    expect(computeGitGraphMinWidth(GIT_GRAPH_DEFAULT_LAYOUT)).toBe(736)

    expect(resolveGitGraphColumnWidths(GIT_GRAPH_DEFAULT_LAYOUT, 1100)).toEqual({
      refs: 160,
      graph: 132,
      message: 564,
      author: 120,
      date: 100
    })
    expect(resolveGitGraphColumnWidths(GIT_GRAPH_DEFAULT_LAYOUT, 680).message).toBe(200)
  })

  it('resizes each column independently from its right edge without squeezing adjacent columns', () => {
    const startResolved = resolveGitGraphColumnWidths(GIT_GRAPH_DEFAULT_LAYOUT, 1100)

    // Resizing columns left of Message keeps Message fluid (null).
    const widerRefs = resizeGitGraphColumn(GIT_GRAPH_DEFAULT_LAYOUT, startResolved, 'refs', 240)
    expect(widerRefs.refs).toBe(240)
    expect(widerRefs.message).toBeNull()

    const widerGraph = resizeGitGraphColumn(
      GIT_GRAPH_DEFAULT_LAYOUT,
      startResolved,
      'graph',
      280,
      132
    )
    expect(widerGraph.graph).toBe(280)
    expect(widerGraph.message).toBeNull()

    // Resizing Message fixes only Message without shrinking Author or Date; resetting restores fluid 1fr.
    const widerMessage = resizeGitGraphColumn(
      GIT_GRAPH_DEFAULT_LAYOUT,
      startResolved,
      'message',
      700
    )
    expect(widerMessage).toMatchObject({ message: 700, author: 120, date: 100 })
    expect(buildGitGraphGridTemplate(widerMessage)).toBe('160px 132px 700px 120px 100px')
    expect(resetGitGraphColumn(widerMessage, 'message').message).toBeNull()

    // Resizing Author freely widens past 136px without touching Date, pinning left-side fluid Message so divider tracks 1:1.
    const widerAuthor = resizeGitGraphColumn(GIT_GRAPH_DEFAULT_LAYOUT, startResolved, 'author', 260)
    expect(widerAuthor).toMatchObject({ message: 564, author: 260, date: 100 })
    expect(
      computeGitGraphDividerGuideX(resolveGitGraphColumnWidths(widerAuthor, 1100), 'author')
    ).toBe(1128)

    // Resizing Date independently widens Date to full-timestamp width without shrinking Author.
    const widerDate = resizeGitGraphColumn(GIT_GRAPH_DEFAULT_LAYOUT, startResolved, 'date', 220)
    expect(widerDate).toMatchObject({ message: 564, author: 120, date: 220 })
  })

  it('preserves a wider persisted graph width without snapping backward and caps auto-fit message width', () => {
    expect(getGitGraphColumnBounds('graph', 132, 600).max).toBe(600)

    const layout = { ...GIT_GRAPH_DEFAULT_LAYOUT, graph: 600 }
    const startResolved = resolveGitGraphColumnWidths(layout, 1200)
    expect(resizeGitGraphColumn(layout, startResolved, 'graph', 620, 132).graph).toBe(600)
    expect(resizeGitGraphColumn(layout, startResolved, 'graph', 580, 132).graph).toBe(580)

    // Wide fluid Message (> 1200px) must not snap backward when nudged wider on ultrawide viewports.
    const ultrawideResolved = resolveGitGraphColumnWidths(GIT_GRAPH_DEFAULT_LAYOUT, 2000)
    expect(ultrawideResolved.message).toBe(1464)
    expect(
      resizeGitGraphColumn(GIT_GRAPH_DEFAULT_LAYOUT, ultrawideResolved, 'message', 1480).message
    ).toBe(1464)
    expect(
      resizeGitGraphColumn(GIT_GRAPH_DEFAULT_LAYOUT, ultrawideResolved, 'message', 1424).message
    ).toBe(1424)

    expect(applyGitGraphAutoFitColumn(GIT_GRAPH_DEFAULT_LAYOUT, 'message', 1000).message).toBe(640)
    // Auto-fitting Date keeps Message fluid when Message was not manually fixed.
    const fittedDate = applyGitGraphAutoFitColumn(GIT_GRAPH_DEFAULT_LAYOUT, 'date', 210)
    expect(fittedDate.date).toBe(210)
    expect(fittedDate.message).toBeNull()
  })

  it('sanitizes persisted layouts and caps corrupted oversized graph widths', () => {
    const sanitized = sanitizeGitGraphLayout({
      refs: 9999,
      graph: 10,
      message: 'bad',
      author: Number.NaN,
      date: 40,
      details: 900
    })
    expect(sanitized).toEqual({
      refs: 480,
      graph: 44,
      message: null,
      author: 120,
      date: 84,
      details: 640
    })

    expect(sanitizeGitGraphLayout(null)).toEqual(GIT_GRAPH_DEFAULT_LAYOUT)
    expect(sanitizeGitGraphLayout({ graph: 999999 }).graph).toBe(1200)
    expect(sanitizeGitGraphLayout({ message: 1464 }).message).toBe(1464)
    expect(sanitizeGitGraphLayout({ message: 999999 }).message).toBe(4096)
    expect(sanitizeGitGraphLayout({ graph: 600, message: 480, date: 210 })).toMatchObject({
      graph: 600,
      message: 480,
      date: 210
    })
  })

  it('adapts date formatting cleanly across width tiers and caps details width on narrow viewports', () => {
    const timestamp = Date.UTC(2026, 10, 27, 18, 29, 14)
    const full = formatGitHistoryTimestampForWidth(timestamp, 200, 'en-US')
    const compact = formatGitHistoryTimestampForWidth(timestamp, 140, 'en-US')
    const dateOnly = formatGitHistoryTimestampForWidth(timestamp, 100, 'en-US')
    expect(full.length).toBeGreaterThan(compact.length)
    expect(compact.length).toBeGreaterThan(dateOnly.length)
    expect(dateOnly.length).toBeGreaterThan(0)

    expect(computeGitGraphDetailsMaxWidth(760)).toBe(400)
    expect(computeGitGraphDetailsMaxWidth(500)).toBe(240)
    expect(computeGitGraphDetailsMaxWidth(1800)).toBe(640)
  })
})

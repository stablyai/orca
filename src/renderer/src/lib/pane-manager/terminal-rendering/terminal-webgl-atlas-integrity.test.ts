import { describe, expect, it } from 'vitest'
import {
  atlas,
  blank,
  fakePane,
  fakeReader,
  glyph,
  ink,
  setupAtlasIntegrityFixture
} from './terminal-webgl-atlas-integrity-test-fixture'
import { verifyPaneWebglAtlasIntegrity } from './terminal-webgl-atlas-integrity'
import { checkAtlasIntegrity, type InkRead } from './terminal-webgl-atlas-sampling'

const fixture = setupAtlasIntegrityFixture()
const { deps, events, register, runTimers } = fixture
const traversal = () => ({ layoutVersion: undefined, cursors: [], startPage: 0 })

describe('checkAtlasIntegrity', () => {
  it('acts on a valid blank after an invalid read, but never calls invalid then ink healthy', () => {
    const pages = (results: InkRead[]) => {
      const multi = atlas()
      for (let i = 1; i < results.length; i++) {
        multi.pages.push({ canvas: { width: 512 + i, height: 512 }, glyphs: [glyph(0)] })
      }
      const reader = fakeReader((canvas) => results[canvas.width - 512])
      return [multi, reader] as const
    }
    const [blankAfter, blankReader] = pages(['unreadable', 'blank'])
    expect(checkAtlasIntegrity(blankAfter, blankReader, traversal(), 2)).toMatchObject({
      outcome: 'poisoned',
      reads: 2
    })
    const [inkAfter, inkReader] = pages(['unreadable', 'ink'])
    expect(checkAtlasIntegrity(inkAfter, inkReader, traversal(), 2)).toEqual({
      outcome: 'inconclusive',
      reads: 2
    })
  })

  it('finds an admitted rect that lost its pixels', () => {
    expect(checkAtlasIntegrity(atlas(), blank, traversal(), 16)).toEqual({
      outcome: 'poisoned',
      finding: { reason: 'blank-page-glyph', page: 0, pageSize: 512 },
      reads: 1
    })
  })
})

describe('verifyPaneWebglAtlasIntegrity', () => {
  it('evicts only the affected atlas and repaints only its eligible visible owners', () => {
    const poisoned = atlas()
    const detecting = fakePane(poisoned)
    const sibling = fakePane(poisoned)
    const coveredLeaf = fakePane(poisoned, { covered: true })
    const lostContext = fakePane(poisoned, { contextLost: true })
    const unrelated = fakePane(atlas())
    const hiddenOwner = fakePane(poisoned)
    register(true, [detecting, sibling, coveredLeaf, lostContext, unrelated])
    register(false, [hiddenOwner])

    verifyPaneWebglAtlasIntegrity(detecting, 'reveal', deps(blank))

    expect(detecting.addon.clearTextureAtlas).toHaveBeenCalledTimes(1)
    expect(sibling.addon.clearTextureAtlas).not.toHaveBeenCalled()
    expect(sibling.refresh).toHaveBeenCalled()
    for (const skipped of [coveredLeaf, lostContext, unrelated, hiddenOwner]) {
      expect(skipped.refresh).not.toHaveBeenCalled()
    }
    expect(events).toEqual([
      expect.objectContaining({ kind: 'webgl-atlas-poisoned', outcome: 'reset', trigger: 'reveal' })
    ])
  })

  it('keeps a coherent DEC 2026 frame by presenting through the synchronized-output path', () => {
    const pane = fakePane(atlas(), { synchronizedOutput: true })
    register(true, [pane])

    verifyPaneWebglAtlasIntegrity(pane, 'reveal', deps(blank))

    expect(pane.refresh).not.toHaveBeenCalled()
    expect(pane.refreshRows).toHaveBeenCalledWith(0, 23, true)
  })

  it.each([
    ['has no eligible owner', { covered: true }],
    ['fails scratch setup', {}]
  ])('serves the second pending atlas after the first %s', (_name, firstOptions) => {
    const busy = fakePane(atlas())
    const first = fakePane(atlas([glyph(0)], 513), firstOptions)
    const second = fakePane(atlas())
    register(true, [busy, first, second])
    // One shared reader, as in production: the first atlas's scratch setup fails, the second reads blank.
    const reader = fakeReader((canvas) => (canvas.width === 513 ? 'unavailable' : 'blank'))
    verifyPaneWebglAtlasIntegrity(busy, 'reveal', deps(ink))
    verifyPaneWebglAtlasIntegrity(first, 'reveal', deps(reader))
    verifyPaneWebglAtlasIntegrity(second, 'reveal', deps(reader))

    runTimers()

    expect(first.addon.clearTextureAtlas).not.toHaveBeenCalled()
    expect(second.addon.clearTextureAtlas).toHaveBeenCalledTimes(1)
    expect(fixture.timers).toHaveLength(0)
  })
})

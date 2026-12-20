import { readFileSync } from 'node:fs'
import { setImmediate } from 'node:timers/promises'
import { Terminal } from '@xterm/xterm'
import { afterEach, expect, it, vi } from 'vitest'
import { buildFontFamily } from '../../../../../shared/styles/monospace-font-family'
import { TerminalLigaturesAddon } from './terminal-ligatures-addon'

const disposers = new Set<() => void>()

afterEach(() => {
  for (const dispose of disposers) {
    dispose()
  }
  vi.unstubAllGlobals()
})

function geistBlob() {
  const bytes = readFileSync('docs/site/src/assets/fonts/Geist-Regular.ttf')
  return new Blob([new Uint8Array(bytes)])
}

function fontFace(blob: () => Promise<Blob> = async () => geistBlob()) {
  return { family: 'Geist', blob }
}

function renderPane({ fontFamily = 'Geist', redraw = false } = {}) {
  let join!: (text: string) => [number, number][]
  const addon = new TerminalLigaturesAddon({ useFontGsub: true })
  const terminal = new Terminal({ fontFamily })
  Object.defineProperty(terminal, 'element', { value: { style: {} } })
  terminal.registerCharacterJoiner = (handler) => {
    join = handler
    return 1
  }
  terminal.deregisterCharacterJoiner = () => true
  const dispose = () => {
    disposers.delete(dispose)
    addon.dispose()
    terminal.dispose()
  }
  let displayed: [number, number][] | undefined
  terminal.refresh = (start, end) => {
    if (redraw && start === 0 && end === terminal.rows - 1) {
      queueMicrotask(() => {
        if (disposers.has(dispose)) {
          displayed = join('->')
        }
      })
    }
  }
  addon.activate(terminal)
  disposers.add(dispose)
  const initial = join('->')
  return { terminal, dispose, join, initial, displayed: () => displayed }
}

it('recovers the first pane when a later pane gets local font access', async () => {
  const queryLocalFonts = vi
    .fn()
    .mockRejectedValueOnce(new DOMException('Activation required', 'SecurityError'))
    .mockResolvedValue([fontFace()])
  vi.stubGlobal('window', { queryLocalFonts })
  const first = renderPane({ redraw: true })
  await setImmediate()
  expect(first.join('->')).toEqual([[0, 2]])

  const second = renderPane()
  await setImmediate()
  expect(first.displayed()).toEqual([])
  expect(second.join('->')).toEqual([])
})

it('keeps the loaded font available until its last pane closes', async () => {
  let faces = [fontFace()]
  vi.stubGlobal('window', { queryLocalFonts: async () => faces })
  const first = renderPane()
  const second = renderPane()
  first.dispose()
  await setImmediate()
  expect(second.join('->')).toEqual([])

  faces = []
  const third = renderPane()
  await setImmediate()
  expect(third.join('->')).toEqual([])
  second.dispose()
  third.dispose()

  const reopened = renderPane()
  await setImmediate()
  expect(reopened.join('->')).toEqual([[0, 2]])
})

it('discards discovery from a closed pane while its replacement waits for access', async () => {
  const stale = Promise.withResolvers<ReturnType<typeof fontFace>[]>()
  const fresh = Promise.withResolvers<ReturnType<typeof fontFace>[]>()
  let discovery = stale.promise
  vi.stubGlobal('window', { queryLocalFonts: () => discovery })
  renderPane().dispose()
  discovery = fresh.promise
  const next = renderPane()

  stale.resolve([fontFace()])
  await setImmediate()
  expect(next.join('->')).toEqual([[0, 2]])
  fresh.resolve([fontFace()])
  await setImmediate()
  expect(next.join('->')).toEqual([])
})

it('discovers a new primary font before the previous pane finishes reading Menlo', async () => {
  const pending = Promise.withResolvers<ArrayBuffer>()
  const abandoned = geistBlob()
  abandoned.arrayBuffer = () => pending.promise
  const fallback = { ...fontFace(async () => abandoned), family: 'Menlo' }
  let faces = [fallback]
  vi.stubGlobal('window', { queryLocalFonts: async () => faces })
  const pane = renderPane({ fontFamily: buildFontFamily('Menlo') })
  await setImmediate()
  pane.dispose()

  faces = [fallback, { ...fontFace(), family: 'Replacement' }]
  const next = renderPane({ fontFamily: buildFontFamily('Replacement'), redraw: true })
  await setImmediate()
  const beforeCompletion = next.displayed()
  pending.resolve(await geistBlob().arrayBuffer())
  await setImmediate()
  expect(beforeCompletion).toEqual([])
  expect(next.join('->')).toEqual([])
})

it('ignores discovery after its last waiter closes while another read is pending', async () => {
  const pending = Promise.withResolvers<Blob>()
  const stale = Promise.withResolvers<ReturnType<typeof fontFace>[]>()
  const fresh = Promise.withResolvers<ReturnType<typeof fontFace>[]>()
  let discovery = Promise.resolve([fontFace(() => pending.promise)])
  vi.stubGlobal('window', { queryLocalFonts: () => discovery })
  const first = renderPane()
  await setImmediate()
  first.dispose()

  discovery = stale.promise
  renderPane({ fontFamily: buildFontFamily('Replacement') }).dispose()
  discovery = fresh.promise
  const next = renderPane({ fontFamily: buildFontFamily('Current') })

  stale.resolve([{ ...fontFace(), family: 'Menlo' }])
  await setImmediate()
  const whileWaiting = next.join('->')
  fresh.resolve([{ ...fontFace(), family: 'Current' }])
  await setImmediate()
  const beforeCompletion = next.join('->')
  pending.resolve(geistBlob())
  await setImmediate()
  expect(whileWaiting).toEqual([[0, 2]])
  expect(beforeCompletion).toEqual([])
})

it('retries a failed face read for earlier panes when a later pane attaches', async () => {
  const face = fontFace(async () => {
    throw new Error('transient face read failure')
  })
  vi.stubGlobal('window', { queryLocalFonts: async () => [face] })
  const first = renderPane()
  await setImmediate()
  expect(first.join('->')).toEqual([[0, 2]])

  face.blob = async () => geistBlob()
  const second = renderPane()
  await setImmediate()
  expect(first.join('->')).toEqual([])
  expect(second.join('->')).toEqual([])
})

it.each(['before', 'after'])(
  'recovers both panes when the read fails %s rediscovery',
  async (when) => {
    const pending = Promise.withResolvers<Blob>()
    let faces = [fontFace(() => pending.promise)]
    vi.stubGlobal('window', { queryLocalFonts: async () => faces })
    const original = renderPane()
    await setImmediate()
    original.dispose()
    const reopened = renderPane({ redraw: true })
    if (when === 'before') {
      pending.reject(new Error('transient font read failure'))
    }
    await setImmediate()
    expect(reopened.join('->')).toEqual([[0, 2]])

    faces = [fontFace(), { ...fontFace(), family: 'Menlo' }]
    renderPane({ fontFamily: 'Menlo' })
    await setImmediate()
    const later = renderPane()
    if (when === 'after') {
      pending.reject(new Error('transient font read failure'))
    }
    await setImmediate()
    expect(later.join('->')).toEqual([])
    expect(reopened.displayed()).toEqual([])
  }
)

it('isolates incomplete CSS families from a valid quoted family in another pane', async () => {
  vi.stubGlobal('window', { queryLocalFonts: async () => [fontFace()] })
  const invalid = renderPane({ fontFamily: '"unfinished' })
  const valid = renderPane({ fontFamily: '"Missing Font", "Geist"' })
  await setImmediate()
  expect(invalid.join('->')).toEqual([[0, 2]])
  expect(valid.join('->')).toEqual([])
})

it('delivers a pending font to panes reopened during the blob and buffer reads', async () => {
  const pendingBlob = Promise.withResolvers<Blob>()
  const pendingBuffer = Promise.withResolvers<ArrayBuffer>()
  const blob = new Blob()
  blob.arrayBuffer = () => pendingBuffer.promise
  let faces = [fontFace(() => pendingBlob.promise)]
  vi.stubGlobal('window', { queryLocalFonts: async () => faces })

  const options = { fontFamily: buildFontFamily('Geist') }
  const first = renderPane(options)
  await setImmediate()
  first.dispose()
  faces = []
  const second = renderPane(options)
  pendingBlob.resolve(blob)
  await setImmediate()
  expect(second.join('->')).toEqual([[0, 2]])

  second.dispose()
  const third = renderPane(options)
  pendingBuffer.resolve(await geistBlob().arrayBuffer())
  await setImmediate()
  expect(third.join('->')).toEqual([])
})

it('applies a loaded face when fontFamily transiently leaves and returns before joining', async () => {
  const pendingBlob = Promise.withResolvers<Blob>()
  const face = fontFace(() => pendingBlob.promise)
  vi.stubGlobal('window', { queryLocalFonts: async () => [face] })

  const returning = renderPane()
  const leaving = renderPane()
  await setImmediate()
  expect(returning.initial).toEqual([[0, 2]])

  returning.terminal.options.fontFamily = 'Fira Code'
  leaving.terminal.options.fontFamily = 'Unknown Font'
  pendingBlob.resolve(geistBlob())
  await setImmediate()
  returning.terminal.options.fontFamily = 'Geist'

  expect(returning.join('->')).toEqual([])
  expect(leaving.join('->')).toEqual([[0, 2]])
})

function packU16(values: readonly number[]): Uint8Array {
  const out = new Uint8Array(values.length * 2)
  const view = new DataView(out.buffer)
  values.forEach((value, index) => view.setUint16(index * 2, value))
  return out
}

function concatBytes(...chunks: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0))
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out
}

function buildCoverageFormat1(glyphs: readonly number[]): Uint8Array {
  return packU16([1, glyphs.length, ...glyphs])
}

function buildCoverageFormat2(
  ranges: readonly { start: number; end: number; index: number }[]
): Uint8Array {
  return packU16([2, ranges.length, ...ranges.flatMap((r) => [r.start, r.end, r.index])])
}

function buildType4Subtable(
  coverage: Uint8Array,
  ligatureSets: readonly (readonly { ligGlyph: number; components: readonly number[] }[])[]
): Uint8Array {
  const headerSize = 2 * (3 + ligatureSets.length)
  const coverageOffset = headerSize
  let cursor = coverageOffset + coverage.byteLength
  const setOffsets: number[] = []
  const setChunks: Uint8Array[] = []

  for (const ligs of ligatureSets) {
    const ligChunks = ligs.map((lig) =>
      packU16([lig.ligGlyph, 1 + lig.components.length, ...lig.components])
    )
    let ligCursor = 2 * (1 + ligs.length)
    const ligOffsets: number[] = []
    for (const chunk of ligChunks) {
      ligOffsets.push(ligCursor)
      ligCursor += chunk.byteLength
    }
    const setBytes = concatBytes(packU16([ligs.length, ...ligOffsets]), ...ligChunks)
    setOffsets.push(cursor)
    cursor += setBytes.byteLength
    setChunks.push(setBytes)
  }

  return concatBytes(
    packU16([1, coverageOffset, ligatureSets.length, ...setOffsets]),
    coverage,
    ...setChunks
  )
}

function buildType1Format1Subtable(glyphId: number, deltaGlyphId: number): Uint8Array {
  return concatBytes(packU16([1, 6, deltaGlyphId & 0xffff]), buildCoverageFormat1([glyphId]))
}

function buildType1Subtable(glyphId: number, substituteId: number): Uint8Array {
  return concatBytes(packU16([2, 8, 1, substituteId]), buildCoverageFormat1([glyphId]))
}

function buildType6Format3Subtable(
  inputGlyphs: readonly number[],
  lookupRecords: readonly [number, number][]
): Uint8Array {
  const firstCoverageOffset = 2 * (5 + inputGlyphs.length + 2 * lookupRecords.length)
  const coverageOffsets = inputGlyphs.map((_, index) => firstCoverageOffset + 6 * index)
  return concatBytes(
    packU16([
      3,
      0,
      inputGlyphs.length,
      ...coverageOffsets,
      0,
      lookupRecords.length,
      ...lookupRecords.flatMap(([seqIndex, lookupIndex]) => [seqIndex, lookupIndex])
    ]),
    ...inputGlyphs.map((glyphId) => buildCoverageFormat1([glyphId]))
  )
}

function buildType8Subtable(
  glyphId: number,
  lookaheadGlyphId: number,
  substituteId: number
): Uint8Array {
  return concatBytes(
    packU16([1, 14, 0, 1, 20, 1, substituteId]),
    buildCoverageFormat1([glyphId]),
    buildCoverageFormat1([lookaheadGlyphId])
  )
}

function buildExtensionSubtable(innerLookupType: number, innerSubtable: Uint8Array): Uint8Array {
  const header = new Uint8Array(8)
  const view = new DataView(header.buffer)
  view.setUint16(0, 1)
  view.setUint16(2, innerLookupType)
  view.setUint32(4, 8)
  return concatBytes(header, innerSubtable)
}

function buildGsubTable(
  lookups: readonly { lookupType: number; subtables: readonly Uint8Array[] }[],
  caltLookupIndices: readonly number[]
): Uint8Array {
  const featureList = packU16([
    1,
    0x6361,
    0x6c74,
    8,
    0,
    caltLookupIndices.length,
    ...caltLookupIndices
  ])
  const lookupListOffset = 12 + featureList.byteLength

  const lookupChunks = lookups.map((lookup) => {
    let subCursor = 2 * (3 + lookup.subtables.length)
    const subOffsets: number[] = []
    for (const sub of lookup.subtables) {
      subOffsets.push(subCursor)
      subCursor += sub.byteLength
    }
    return concatBytes(
      packU16([lookup.lookupType, 0, lookup.subtables.length, ...subOffsets]),
      ...lookup.subtables
    )
  })

  let lookupCursor = 2 * (1 + lookupChunks.length)
  const lookupOffsets: number[] = []
  for (const chunk of lookupChunks) {
    lookupOffsets.push(lookupCursor)
    lookupCursor += chunk.byteLength
  }

  return concatBytes(
    packU16([1, 0, 10, 12, lookupListOffset]),
    packU16([0]),
    featureList,
    packU16([lookupChunks.length, ...lookupOffsets]),
    ...lookupChunks
  )
}

function fontFaceWithGsub(gsub: Uint8Array) {
  const base = new Uint8Array(readFileSync('docs/site/src/assets/fonts/Geist-Regular.ttf'))
  const baseView = new DataView(base.buffer, base.byteOffset, base.byteLength)
  const numTables = baseView.getUint16(4)
  const newOffset = (base.byteLength + 3) & ~3
  const patched = new Uint8Array(newOffset + gsub.byteLength)
  patched.set(base, 0)
  patched.set(gsub, newOffset)
  const patchedView = new DataView(patched.buffer)
  for (let i = 0; i < numTables; i++) {
    const rec = 12 + i * 16
    const tag = String.fromCharCode(
      patched[rec],
      patched[rec + 1],
      patched[rec + 2],
      patched[rec + 3]
    )
    if (tag === 'GSUB') {
      patchedView.setUint32(rec + 8, newOffset)
      patchedView.setUint32(rec + 12, gsub.byteLength)
      break
    }
  }
  const data = new Blob([patched])
  return fontFace(async () => data)
}

// Geist-Regular glyph IDs: '!' = 749, '-' = 773, '=' = 848, '>' = 850, '<' = 851
it('joins calt ligatures encoded directly as GSUB lookup type 4', async () => {
  const excl = 749
  const hyphen = 773
  const eq = 848
  const gt = 850

  // Lookup 0 (Format 1 coverage): '!==' -> 900, '->' -> 901, '--' -> 902
  const lookup0 = buildType4Subtable(buildCoverageFormat1([excl, hyphen]), [
    [{ ligGlyph: 900, components: [eq, eq] }],
    [
      { ligGlyph: 901, components: [gt] },
      { ligGlyph: 902, components: [hyphen] }
    ]
  ])
  // Lookup 1 (Format 2 coverage over 848..848 and 902..902): '===' / '==' / '=>', plus '[902, >]' -> '-->'
  const lookup1 = buildType4Subtable(
    buildCoverageFormat2([
      { start: eq, end: eq, index: 0 },
      { start: 902, end: 902, index: 1 }
    ]),
    [
      [
        { ligGlyph: 903, components: [eq, eq] },
        { ligGlyph: 904, components: [eq] },
        { ligGlyph: 905, components: [gt] }
      ],
      [{ ligGlyph: 906, components: [gt] }]
    ]
  )
  const face = fontFaceWithGsub(
    buildGsubTable(
      [
        { lookupType: 4, subtables: [lookup0] },
        { lookupType: 4, subtables: [lookup1] }
      ],
      [0, 1]
    )
  )
  vi.stubGlobal('window', { queryLocalFonts: async () => [face] })

  const pane = renderPane()
  await setImmediate()
  expect(pane.join('->->')).toEqual([
    [0, 2],
    [2, 4]
  ])
  expect(pane.join('=== ==')).toEqual([
    [0, 3],
    [4, 6]
  ])
  // Consumed '=' in '!==' must not falsely chain with trailing '>' into '=>'.
  expect(pane.join('!==>')).toEqual([[0, 3]])
  // Chained type-4 contraction ('--' -> 902, then '902 >' -> 906) spans all 3 code points.
  expect(pane.join('-->')).toEqual([[0, 3]])
  // UTF-16 surrogate remapping still applies to type-4 font ranges.
  expect(pane.join('😀--')).toEqual([[2, 4]])
})

it('unwraps GSUB lookup type 7 extension tables for type-4, type-6, and type-8 calt lookups', async () => {
  const excl = 749
  const hyphen = 773
  const eq = 848
  const gt = 850
  const lt = 851

  // Lookup 0: Type 7 wrapping Type 1 single substitution ('=' -> 910), referenced by Lookup 2
  const extType1 = buildExtensionSubtable(1, buildType1Subtable(eq, 910))
  // Lookup 1: Type 7 wrapping Type 4 ligature ('->' -> 911)
  const extType4 = buildExtensionSubtable(
    4,
    buildType4Subtable(buildCoverageFormat1([hyphen]), [[{ ligGlyph: 911, components: [gt] }]])
  )
  // Lookup 2: Type 7 wrapping Type 6 Format 3 ('==' -> applies Lookup 0 at index 0)
  const extType6 = buildExtensionSubtable(6, buildType6Format3Subtable([eq, eq], [[0, 0]]))
  // Lookup 3: Type 7 wrapping Type 8 reverse chaining ('!' before '<' -> 912)
  const extType8 = buildExtensionSubtable(8, buildType8Subtable(excl, lt, 912))

  const face = fontFaceWithGsub(
    buildGsubTable(
      [
        { lookupType: 7, subtables: [extType1] },
        { lookupType: 7, subtables: [extType4] },
        { lookupType: 7, subtables: [extType6] },
        { lookupType: 7, subtables: [extType8] }
      ],
      [1, 2, 3]
    )
  )
  vi.stubGlobal('window', { queryLocalFonts: async () => [face] })

  const pane = renderPane()
  await setImmediate()
  expect(pane.join('-> == !<')).toEqual([
    [0, 2],
    [3, 5],
    [6, 8]
  ])
})

it('applies direct GSUB type-1 calt lookups before downstream ligature lookups', async () => {
  const hyphen = 773
  const gt = 850

  // Lookup 0: direct Type 1 Format 1 ('-' = 773 -> 910 via +137 delta)
  const type1Delta = buildType1Format1Subtable(hyphen, 137)
  // Lookup 1: direct Type 1 Format 2 ('>' = 850 -> 911)
  const type1Subst = buildType1Subtable(gt, 911)
  // Lookup 2: direct Type 4 joining the substituted alternates [910, 911] -> 912
  const type4Join = buildType4Subtable(buildCoverageFormat1([910]), [
    [{ ligGlyph: 912, components: [911] }]
  ])

  const face = fontFaceWithGsub(
    buildGsubTable(
      [
        { lookupType: 1, subtables: [type1Delta] },
        { lookupType: 1, subtables: [type1Subst] },
        { lookupType: 4, subtables: [type4Join] }
      ],
      [0, 1, 2]
    )
  )
  vi.stubGlobal('window', { queryLocalFonts: async () => [face] })

  const pane = renderPane()
  await setImmediate()
  // '->' joins via type-1 alternates, while unpaired '-' and '>' emit no 1-cell ranges.
  expect(pane.join('-> -x >x =>')).toEqual([[0, 2]])
})

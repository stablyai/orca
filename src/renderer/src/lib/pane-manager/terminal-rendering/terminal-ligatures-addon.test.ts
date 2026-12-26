import { readFileSync } from 'node:fs'
import { setImmediate } from 'node:timers/promises'
import { Terminal } from '@xterm/xterm'
import { afterEach, expect, it, vi } from 'vitest'
import { buildFontFamily } from '../../../../../shared/styles/monospace-font-family'
import { TerminalLigaturesAddon } from './terminal-ligatures-addon'
import {
  buildClassDefFormat1,
  buildClassDefFormat2,
  buildCoverageFormat1,
  buildCoverageFormat2,
  buildExtensionSubtable,
  buildGsubTable,
  buildType1Format1Subtable,
  buildType1Subtable,
  buildType4Subtable,
  buildType6Format1Subtable,
  buildType6Format2Subtable,
  buildType6Format3Subtable,
  buildType8Subtable,
  concatBytes,
  fontFaceWithGsub,
  packU16
} from './terminal-ligatures-gsub-test-fixture'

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

it('selects distinct type-6 format-1 rule sets across multi-glyph format-2 coverage ranges', async () => {
  const hyphen = 773 // range 0: [773..774] -> coverage index 0 (773), 1 (774)
  const nextGlyph = 774
  const eq = 848 // range 1: [848..848] -> coverage index 2
  const gt = 850

  const type1Hyphen = buildType1Subtable(hyphen, 910)
  const type1Next = buildType1Subtable(nextGlyph, 911)
  const type1Eq = buildType1Subtable(eq, 912)
  const coverage = buildCoverageFormat2([
    { start: hyphen, end: nextGlyph, index: 0 },
    { start: eq, end: eq, index: 2 }
  ])
  const type6Fmt1 = buildType6Format1Subtable(coverage, [
    [{ input: [gt], lookupRecords: [[0, 0]] }],
    [{ input: [gt], lookupRecords: [[0, 1]] }],
    [{ input: [gt], lookupRecords: [[0, 2]] }]
  ])

  const type4Join = buildType4Subtable(buildCoverageFormat1([910, 912]), [
    [{ ligGlyph: 920, components: [gt, eq] }],
    [{ ligGlyph: 921, components: [gt, gt] }]
  ])

  const face = fontFaceWithGsub(
    buildGsubTable(
      [
        { lookupType: 1, subtables: [type1Hyphen] },
        { lookupType: 1, subtables: [type1Next] },
        { lookupType: 1, subtables: [type1Eq] },
        { lookupType: 6, subtables: [type6Fmt1] },
        { lookupType: 4, subtables: [type4Join] }
      ],
      [3, 4]
    )
  )
  vi.stubGlobal('window', { queryLocalFonts: async () => [face] })

  const pane = renderPane()
  await setImmediate()
  expect(pane.join('=>>')).toEqual([[0, 3]])
  expect(pane.join('->=')).toEqual([[0, 3]])
  expect(pane.join('=>=')).toEqual([[0, 2]])
  expect(pane.join('->>')).toEqual([[0, 2]])
})

it('keeps type-1 substitutions when every glyph in a format-2 coverage range is substituted', async () => {
  const eq = 848
  const gt = 850

  // Type 1 substitutes all glyphs in [848..850] via Format 2 coverage
  const type1Range = concatBytes(
    packU16([2, 12, 3, 910, 911, 912]),
    buildCoverageFormat2([{ start: eq, end: gt, index: 0 }])
  )
  // Type 6 Format 3 uses Format 2 coverage [848..850] at input position 0, followed by '>'
  const type6Fmt3Range = concatBytes(
    packU16([3, 0, 2, 18, 28, 0, 1, 0, 0]),
    buildCoverageFormat2([{ start: eq, end: gt, index: 0 }]),
    buildCoverageFormat1([gt])
  )
  // Downstream Type 4 joins [910, gt, eq] -> 920 and [912, gt, gt] -> 921
  const type4Join = buildType4Subtable(buildCoverageFormat1([910, 912]), [
    [{ ligGlyph: 920, components: [gt, eq] }],
    [{ ligGlyph: 921, components: [gt, gt] }]
  ])

  const face = fontFaceWithGsub(
    buildGsubTable(
      [
        { lookupType: 1, subtables: [type1Range] },
        { lookupType: 6, subtables: [type6Fmt3Range] },
        { lookupType: 4, subtables: [type4Join] }
      ],
      [1, 2]
    )
  )
  vi.stubGlobal('window', { queryLocalFonts: async () => [face] })

  const pane = renderPane()
  await setImmediate()
  expect(pane.join('=>=')).toEqual([[0, 3]])
  expect(pane.join('>>>')).toEqual([[0, 3]])
  expect(pane.join('=>>')).toEqual([[0, 2]])
  expect(pane.join('-x>')).toEqual([])

  // Equivalent substitutions split across separate Type-1 subtables in the same lookup
  pane.dispose()
  const splitFace = fontFaceWithGsub(
    buildGsubTable(
      [
        {
          lookupType: 1,
          subtables: [
            buildType1Subtable(eq, 910),
            buildType1Subtable(849, 911),
            buildType1Subtable(gt, 912)
          ]
        },
        { lookupType: 6, subtables: [type6Fmt3Range] },
        { lookupType: 4, subtables: [type4Join] }
      ],
      [1, 2]
    )
  )
  vi.stubGlobal('window', { queryLocalFonts: async () => [splitFace] })
  const splitPane = renderPane()
  await setImmediate()
  expect(splitPane.join('=>=')).toEqual([[0, 3]])
  expect(splitPane.join('>>>')).toEqual([[0, 3]])
  expect(splitPane.join('=>>')).toEqual([[0, 2]])
})

it('retains fallback joining without repeated blob reads for unsupported calt combinations', async () => {
  const { loadBuffer } = await import('@xterm/addon-ligatures')
  const hyphen = 773
  const gt = 850

  // Case A: calt includes a Type 6 format 3 lookup referencing a Type 4 ligature lookup
  const type4Lig = buildType4Subtable(buildCoverageFormat1([hyphen]), [
    [{ ligGlyph: 920, components: [gt] }]
  ])
  const type6ToType4 = buildType6Format3Subtable([hyphen, gt], [[0, 0]])
  const nestedGsub = buildGsubTable(
    [
      { lookupType: 4, subtables: [type4Lig] },
      { lookupType: 6, subtables: [type6ToType4] }
    ],
    [1]
  )
  const nestedFaceBase = fontFaceWithGsub(nestedGsub)
  expect(loadBuffer(await (await nestedFaceBase.blob!()).arrayBuffer())).toBeNull()

  const blobSpy = vi.fn(nestedFaceBase.blob!)
  const nestedFace = { ...nestedFaceBase, blob: blobSpy }
  vi.stubGlobal('window', { queryLocalFonts: async () => [nestedFace] })

  const first = renderPane()
  await setImmediate()
  expect(first.join('->')).toEqual([[0, 2]])
  expect(blobSpy).toHaveBeenCalledTimes(1)

  const second = renderPane()
  await setImmediate()
  expect(second.join('->')).toEqual([[0, 2]])
  expect(blobSpy).toHaveBeenCalledTimes(1)
})

it('keeps every type-6 format-1 rule that shares a first glyph', async () => {
  const hyphen = 773
  const eq = 848
  const gt = 850
  const face = fontFaceWithGsub(
    buildGsubTable(
      [
        { lookupType: 1, subtables: [buildType1Subtable(hyphen, 910)] },
        {
          lookupType: 6,
          subtables: [
            buildType6Format1Subtable(buildCoverageFormat1([hyphen]), [
              [
                { input: [gt], lookupRecords: [[0, 0]] },
                { input: [eq], lookupRecords: [[0, 0]] }
              ]
            ])
          ]
        }
      ],
      [1]
    )
  )
  vi.stubGlobal('window', { queryLocalFonts: async () => [face] })

  const pane = renderPane()
  await setImmediate()
  expect(pane.join('->')).toEqual([[0, 2]])
  expect(pane.join('-=')).toEqual([[0, 2]])
})

it('matches type-6 format-2 rules by format-1, format-2, and implicit class 0', async () => {
  const colon = 746
  const semi = 747
  const gt = 850

  const rangeFace = fontFaceWithGsub(
    buildGsubTable(
      [
        { lookupType: 1, subtables: [buildType1Subtable(semi, 910)] },
        {
          lookupType: 6,
          subtables: [
            buildType6Format2Subtable(
              buildCoverageFormat2([{ start: colon, end: semi, index: 0 }]),
              buildClassDefFormat2([
                { start: colon, end: colon, classId: 1 },
                { start: semi, end: semi, classId: 2 },
                { start: gt, end: gt, classId: 3 }
              ]),
              [null, null, [{ input: [3], lookupRecords: [[0, 0]] }]]
            )
          ]
        }
      ],
      [1]
    )
  )
  vi.stubGlobal('window', { queryLocalFonts: async () => [rangeFace] })
  const rangePane = renderPane()
  await setImmediate()
  expect(rangePane.join(';>')).toEqual([[0, 2]])
  expect(rangePane.join(':>')).toEqual([])
  rangePane.dispose()

  const class0Face = fontFaceWithGsub(
    buildGsubTable(
      [
        { lookupType: 1, subtables: [buildType1Subtable(semi, 910)] },
        {
          lookupType: 6,
          subtables: [
            buildType6Format2Subtable(
              buildCoverageFormat1([semi]),
              buildClassDefFormat2([{ start: gt, end: gt, classId: 1 }]),
              [[{ input: [1], lookupRecords: [[0, 0]] }], null]
            )
          ]
        }
      ],
      [1]
    )
  )
  vi.stubGlobal('window', { queryLocalFonts: async () => [class0Face] })
  const class0Pane = renderPane()
  await setImmediate()
  expect(class0Pane.join(';>')).toEqual([[0, 2]])
  class0Pane.dispose()

  const format1Face = fontFaceWithGsub(
    buildGsubTable(
      [
        { lookupType: 1, subtables: [buildType1Subtable(semi, 910)] },
        {
          lookupType: 6,
          subtables: [
            buildType6Format2Subtable(
              buildCoverageFormat1([semi]),
              buildClassDefFormat1(semi, [2]),
              [null, null, [{ input: [0], lookupRecords: [[0, 0]] }]]
            )
          ]
        }
      ],
      [1]
    )
  )
  vi.stubGlobal('window', { queryLocalFonts: async () => [format1Face] })
  const format1Pane = renderPane()
  await setImmediate()
  expect(format1Pane.join(';x')).toEqual([[0, 2]])
  expect(format1Pane.join(':>')).toEqual([])
})

it('applies every type-1 substitution recorded at one type-6 input position', async () => {
  const eq = 848
  const gt = 850
  const face = fontFaceWithGsub(
    buildGsubTable(
      [
        { lookupType: 1, subtables: [buildType1Subtable(eq, 910)] },
        { lookupType: 1, subtables: [buildType1Subtable(910, 911)] },
        {
          lookupType: 6,
          subtables: [
            buildType6Format1Subtable(buildCoverageFormat1([eq]), [
              [
                {
                  input: [gt],
                  lookupRecords: [
                    [0, 0],
                    [0, 1]
                  ]
                }
              ]
            ])
          ]
        },
        {
          lookupType: 4,
          subtables: [
            buildType4Subtable(buildCoverageFormat1([911]), [
              [{ ligGlyph: 920, components: [gt, eq] }]
            ])
          ]
        }
      ],
      [2, 3]
    )
  )
  vi.stubGlobal('window', { queryLocalFonts: async () => [face] })

  const pane = renderPane()
  await setImmediate()
  expect(pane.join('=>=')).toEqual([[0, 3]])
})

it('rejects calt lookups whose flags require mark filtering', async () => {
  const { loadBuffer } = await import('@xterm/addon-ligatures')
  const hyphen = 773
  const gt = 850
  const rule = buildType6Format1Subtable(buildCoverageFormat1([hyphen]), [
    [{ input: [gt], lookupRecords: [[0, 0]] }]
  ])
  const flagged = fontFaceWithGsub(
    buildGsubTable(
      [
        { lookupType: 1, lookupFlag: 0x0008, subtables: [buildType1Subtable(hyphen, 910)] },
        { lookupType: 6, subtables: [rule] }
      ],
      [1]
    )
  )
  const plain = fontFaceWithGsub(
    buildGsubTable(
      [
        { lookupType: 1, subtables: [buildType1Subtable(hyphen, 910)] },
        { lookupType: 6, subtables: [rule] }
      ],
      [1]
    )
  )

  expect(loadBuffer(await (await flagged.blob!()).arrayBuffer())).toBeNull()
  expect(loadBuffer(await (await plain.blob!()).arrayBuffer())).not.toBeNull()

  vi.stubGlobal('window', { queryLocalFonts: async () => [flagged] })
  const flaggedPane = renderPane()
  await setImmediate()
  // Fallback joins =>; a rejected face must leave that joiner in place.
  expect(flaggedPane.join('=>')).toEqual([[0, 2]])
  flaggedPane.dispose()

  vi.stubGlobal('window', { queryLocalFonts: async () => [plain] })
  const pane = renderPane()
  await setImmediate()
  expect(pane.join('->')).toEqual([[0, 2]])
  // This face does not join =>, so fallback's [[0, 2]] would mean the font joiner never installed.
  expect(pane.join('=>')).toEqual([])
})

it('wraps a contextual type-1 delta into an unsigned glyph id', async () => {
  const { loadBuffer } = await import('@xterm/addon-ligatures')
  const hyphen = 773
  const gt = 850
  const wrapped = (hyphen - 32768) & 0xffff
  // A signed modulo leaves 773-32768 negative, so the later ligature misses.
  const face = fontFaceWithGsub(
    buildGsubTable(
      [
        { lookupType: 1, subtables: [buildType1Format1Subtable(hyphen, -32768)] },
        {
          lookupType: 6,
          subtables: [
            buildType6Format1Subtable(buildCoverageFormat1([hyphen]), [
              [{ input: [gt], lookupRecords: [[0, 0]] }]
            ])
          ]
        },
        {
          lookupType: 4,
          subtables: [
            buildType4Subtable(buildCoverageFormat1([wrapped]), [
              [{ ligGlyph: 920, components: [gt, gt] }]
            ])
          ]
        }
      ],
      [1, 2]
    )
  )
  const font = loadBuffer(await (await face.blob!()).arrayBuffer())
  expect(font).not.toBeNull()
  expect(font?.findLigatureRanges('->>')).toEqual([[0, 3]])

  vi.stubGlobal('window', { queryLocalFonts: async () => [face] })
  const pane = renderPane()
  await setImmediate()
  expect(pane.join('->>')).toEqual([[0, 3]])
})

it('preserves both rules when lookahead sequences share a prefix', async () => {
  const { loadBuffer } = await import('@xterm/addon-ligatures')
  const hyphen = 773
  const gt = 850
  const eq = 848
  const lt = 851
  const subHyphen = 910

  const face = fontFaceWithGsub(
    buildGsubTable(
      [
        { lookupType: 1, subtables: [buildType1Subtable(hyphen, subHyphen)] },
        {
          lookupType: 6,
          subtables: [
            buildType6Format1Subtable(buildCoverageFormat1([hyphen]), [
              [
                { input: [], lookahead: [gt, eq], lookupRecords: [[0, 0]] },
                { input: [], lookahead: [gt, lt], lookupRecords: [[0, 0]] }
              ]
            ])
          ]
        },
        {
          lookupType: 4,
          subtables: [
            buildType4Subtable(buildCoverageFormat1([subHyphen]), [
              [
                { ligGlyph: 920, components: [gt, eq] },
                { ligGlyph: 921, components: [gt, lt] }
              ]
            ])
          ]
        }
      ],
      [1, 2]
    )
  )

  const font = loadBuffer(await (await face.blob!()).arrayBuffer())
  expect(font).not.toBeNull()
  expect(font?.findLigatureRanges('->=')).toEqual([[0, 3]])
  expect(font?.findLigatureRanges('-><')).toEqual([[0, 3]])
  expect(font?.findLigatureRanges('->')).toEqual([])
})

it('prefers earlier subtable rules over later subtable rules within the same lookup', async () => {
  const { loadBuffer } = await import('@xterm/addon-ligatures')
  const hyphen = 773
  const gt = 850
  const xGlyph = 877
  const firstSub = 910
  const secondSub = 911

  const face = fontFaceWithGsub(
    buildGsubTable(
      [
        { lookupType: 1, subtables: [buildType1Subtable(hyphen, firstSub)] },
        { lookupType: 1, subtables: [buildType1Subtable(hyphen, secondSub)] },
        {
          lookupType: 6,
          subtables: [
            buildType6Format1Subtable(buildCoverageFormat1([hyphen]), [
              [
                { input: [], lookahead: [xGlyph], lookupRecords: [[0, 1]] },
                { input: [], lookahead: [xGlyph], lookupRecords: [[0, 1]] },
                { input: [], lookahead: [gt], lookupRecords: [[0, 0]] }
              ]
            ]),
            buildType6Format1Subtable(buildCoverageFormat1([hyphen]), [
              [{ input: [], lookahead: [gt], lookupRecords: [[0, 1]] }]
            ])
          ]
        },
        {
          lookupType: 4,
          subtables: [
            buildType4Subtable(buildCoverageFormat1([firstSub, secondSub]), [
              [{ ligGlyph: 920, components: [gt, gt] }],
              [{ ligGlyph: 921, components: [gt] }]
            ])
          ]
        }
      ],
      [2, 3]
    )
  )

  const font = loadBuffer(await (await face.blob!()).arrayBuffer())
  expect(font).not.toBeNull()
  expect(font?.findLigatureRanges('->>')).toEqual([[0, 3]])
})

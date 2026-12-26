import { readFileSync } from 'node:fs'

export function packU16(values: readonly number[]): Uint8Array {
  const out = new Uint8Array(values.length * 2)
  const view = new DataView(out.buffer)
  values.forEach((value, index) => view.setUint16(index * 2, value))
  return out
}

export function concatBytes(...chunks: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0))
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out
}

export function buildCoverageFormat1(glyphs: readonly number[]): Uint8Array {
  return packU16([1, glyphs.length, ...glyphs])
}

export function buildCoverageFormat2(
  ranges: readonly { start: number; end: number; index: number }[]
): Uint8Array {
  return packU16([2, ranges.length, ...ranges.flatMap((r) => [r.start, r.end, r.index])])
}

export function buildType4Subtable(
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

export function buildType1Format1Subtable(glyphId: number, deltaGlyphId: number): Uint8Array {
  return concatBytes(packU16([1, 6, deltaGlyphId & 0xffff]), buildCoverageFormat1([glyphId]))
}

export function buildType1Subtable(glyphId: number, substituteId: number): Uint8Array {
  return concatBytes(packU16([2, 8, 1, substituteId]), buildCoverageFormat1([glyphId]))
}

export function buildType6Format3Subtable(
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

export function buildType8Subtable(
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

export function buildExtensionSubtable(
  innerLookupType: number,
  innerSubtable: Uint8Array
): Uint8Array {
  const header = new Uint8Array(8)
  const view = new DataView(header.buffer)
  view.setUint16(0, 1)
  view.setUint16(2, innerLookupType)
  view.setUint32(4, 8)
  return concatBytes(header, innerSubtable)
}

export function buildGsubTable(
  lookups: readonly {
    lookupType: number
    lookupFlag?: number
    subtables: readonly Uint8Array[]
  }[],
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
      packU16([lookup.lookupType, lookup.lookupFlag ?? 0, lookup.subtables.length, ...subOffsets]),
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

export function fontFaceWithGsub(gsub: Uint8Array) {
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
  return { family: 'Geist', blob: async () => data }
}

export function buildType6Format1Subtable(
  coverage: Uint8Array,
  ruleSets: readonly (readonly {
    backtrack?: readonly number[]
    input: readonly number[]
    lookahead?: readonly number[]
    lookupRecords: readonly [number, number][]
  }[])[]
): Uint8Array {
  const headerSize = 2 * (3 + ruleSets.length)
  const coverageOffset = headerSize
  let cursor = coverageOffset + coverage.byteLength
  const setOffsets: number[] = []
  const setChunks: Uint8Array[] = []

  for (const rules of ruleSets) {
    const ruleChunks = rules.map((rule) => {
      const backtrack = rule.backtrack ?? []
      const lookahead = rule.lookahead ?? []
      return packU16([
        backtrack.length,
        ...backtrack,
        1 + rule.input.length,
        ...rule.input,
        lookahead.length,
        ...lookahead,
        rule.lookupRecords.length,
        ...rule.lookupRecords.flatMap(([seqIndex, lookupIndex]) => [seqIndex, lookupIndex])
      ])
    })
    let ruleCursor = 2 * (1 + rules.length)
    const ruleOffsets: number[] = []
    for (const chunk of ruleChunks) {
      ruleOffsets.push(ruleCursor)
      ruleCursor += chunk.byteLength
    }
    const setBytes = concatBytes(packU16([rules.length, ...ruleOffsets]), ...ruleChunks)
    setOffsets.push(cursor)
    cursor += setBytes.byteLength
    setChunks.push(setBytes)
  }

  return concatBytes(
    packU16([1, coverageOffset, ruleSets.length, ...setOffsets]),
    coverage,
    ...setChunks
  )
}

export function buildClassDefFormat1(startGlyph: number, classes: readonly number[]): Uint8Array {
  return packU16([1, startGlyph, classes.length, ...classes])
}

export function buildClassDefFormat2(
  ranges: readonly { start: number; end: number; classId: number }[]
): Uint8Array {
  return packU16([
    2,
    ranges.length,
    ...ranges.flatMap((range) => [range.start, range.end, range.classId])
  ])
}

export function buildType6Format2Subtable(
  coverage: Uint8Array,
  inputClassDef: Uint8Array,
  classSets: readonly (
    | readonly {
        input: readonly number[]
        lookupRecords: readonly [number, number][]
      }[]
    | null
  )[]
): Uint8Array {
  const emptyClassDef = buildClassDefFormat2([])
  const headerSize = 2 * (6 + classSets.length)
  let cursor = headerSize
  const coverageOffset = cursor
  cursor += coverage.byteLength
  const backtrackOffset = cursor
  cursor += emptyClassDef.byteLength
  const inputOffset = cursor
  cursor += inputClassDef.byteLength
  const lookaheadOffset = cursor
  cursor += emptyClassDef.byteLength
  const setOffsets: number[] = []
  const setChunks: Uint8Array[] = []

  for (const rules of classSets) {
    if (!rules) {
      setOffsets.push(0)
      continue
    }
    const ruleChunks = rules.map((rule) =>
      packU16([
        0,
        1 + rule.input.length,
        ...rule.input,
        0,
        rule.lookupRecords.length,
        ...rule.lookupRecords.flatMap(([seqIndex, lookupIndex]) => [seqIndex, lookupIndex])
      ])
    )
    let ruleCursor = 2 * (1 + rules.length)
    const ruleOffsets: number[] = []
    for (const chunk of ruleChunks) {
      ruleOffsets.push(ruleCursor)
      ruleCursor += chunk.byteLength
    }
    const setBytes = concatBytes(packU16([rules.length, ...ruleOffsets]), ...ruleChunks)
    setOffsets.push(cursor)
    cursor += setBytes.byteLength
    setChunks.push(setBytes)
  }

  return concatBytes(
    packU16([
      2,
      coverageOffset,
      backtrackOffset,
      inputOffset,
      lookaheadOffset,
      classSets.length,
      ...setOffsets
    ]),
    coverage,
    emptyClassDef,
    inputClassDef,
    emptyClassDef,
    ...setChunks
  )
}

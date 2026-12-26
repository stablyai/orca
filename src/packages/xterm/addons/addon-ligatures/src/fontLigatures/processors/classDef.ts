import { ClassDefTable } from '../tables';

/**
 * Get the number of the class to which the glyph belongs, or null if it doesn't
 * belong to any of them.
 *
 * @param table JSON representation of the class def table
 * @param glyphId Index of the glyph to look for
 */
export default function getGlyphClass(table: ClassDefTable, glyphId: number | [number, number]): Map<number | [number, number], number | null> {
  if (Array.isArray(glyphId)) {
    return getRangeGlyphClass(table, glyphId);
  }
  return new Map([[
    glyphId,
    getIndividualGlyphClass(table, glyphId)
  ]]);
}

function getRangeGlyphClass(table: ClassDefTable, glyphId: [number, number]): Map<number | [number, number], number | null> {
  let classStart: number = glyphId[0];
  let currentClass: number | null = getIndividualGlyphClass(table, classStart);
  let search: number = glyphId[0] + 1;

  const result = new Map<[number, number] | number, number | null>();

  while (search < glyphId[1]) {
    const clazz = getIndividualGlyphClass(table, search);
    if (clazz !== currentClass) {
      if (search - classStart <= 1) {
        result.set(classStart, currentClass);
      } else {
        result.set([classStart, search], currentClass);
      }
      classStart = search;
      currentClass = clazz;
    }
    search++;
  }

  if (search - classStart <= 1) {
    result.set(classStart, currentClass);
  } else {
    result.set([classStart, search], currentClass);
  }

  return result;
}

function getIndividualGlyphClass(table: ClassDefTable, glyphId: number): number | null {
  if (table.format === 1) {
    const idx = glyphId - table.startGlyph;
    return idx >= 0 && idx < table.classes.length ? table.classes[idx] : 0;
  }
  if (table.format === 2) {
    for (const range of table.ranges) {
      if (range.start <= glyphId && range.end >= glyphId) {
        return range.classId;
      }
    }
    return 0;
  }

  return null;
}

const classGlyphsCache = new WeakMap<ClassDefTable, Map<string, (number | [number, number])[]>>();

export function listClassGlyphs(table: ClassDefTable, index: number, numGlyphs = 0): (number | [number, number])[] {
  let tableCache = classGlyphsCache.get(table);
  const cacheKey = `${index}:${numGlyphs}`;
  const cached = tableCache?.get(cacheKey);
  if (cached) {
    return cached;
  }

  const results: (number | [number, number])[] = [];
  let rangeStart: number | null = null;
  for (let glyphId = 0; glyphId < numGlyphs; glyphId++) {
    if (getIndividualGlyphClass(table, glyphId) === index) {
      if (rangeStart === null) {
        rangeStart = glyphId;
      }
    } else if (rangeStart !== null) {
      results.push(rangeStart === glyphId - 1 ? rangeStart : [rangeStart, glyphId]);
      rangeStart = null;
    }
  }
  if (rangeStart !== null) {
    results.push(rangeStart === numGlyphs - 1 ? rangeStart : [rangeStart, numGlyphs]);
  }

  if (!tableCache) {
    tableCache = new Map();
    classGlyphsCache.set(table, tableCache);
  }
  tableCache.set(cacheKey, results);
  return results;
}

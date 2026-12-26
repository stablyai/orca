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
    const offset = glyphId - table.startGlyph;
    return offset >= 0 && offset < table.classes.length ? table.classes[offset] : 0;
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

export function listClassGlyphs(table: ClassDefTable, index: number, glyphCount = 0): (number | [number, number])[] {
  const results: (number | [number, number])[] = [];
  let start: number | null = null;
  for (let glyphId = 0; glyphId < glyphCount; glyphId++) {
    if (getIndividualGlyphClass(table, glyphId) === index) {
      if (start === null) {
        start = glyphId;
      }
    } else if (start !== null) {
      results.push(start === glyphId - 1 ? start : [start, glyphId]);
      start = null;
    }
  }
  if (start !== null) {
    results.push(start === glyphCount - 1 ? start : [start, glyphCount]);
  }
  return results;
}

/**
 * Orca: layout for terminal rows with right-to-left (RTL) text: Hebrew, Arabic, Persian, Urdu and others.
 * Only drawing and mouse positions use it; the buffer keeps logical order, so copied text is right.
 */

import type { IBufferLine } from 'common/buffer/Types';
import { CellData } from 'common/buffer/CellData';
import { Attributes } from 'common/buffer/Constants';

export interface IBidiJoin {
  /** Columns on screen. */
  start: number;
  end: number;
  /** The same cells in the buffer. */
  logicalStart: number;
  logicalEnd: number;
}

export interface IBidiRow {
  /** Screen column to buffer column. */
  toLogical: Uint16Array;
  /** 1 where the cell at that buffer column reads right to left. */
  rtl: Uint8Array;
  joins: IBidiJoin[];
  /** Text that starts at the right: its columns on screen, then in the buffer. */
  segments: [number, number, number, number][];
}

const enum Kind { NEUTRAL, LTR, RTL, NUMBER }

interface IUnit {
  col: number;
  width: number;
  chars: string;
  fg: number;
  bg: number;
  /** Underline style and colour. */
  ext: number;
}

const MIRROR: { [char: string]: string } = {
  '(': ')', ')': '(', '[': ']', ']': '[', '{': '}', '}': '{', '<': '>', '>': '<', '«': '»', '»': '«', '❯': '❮', '›': '‹'
};
/** Arabic, Persian, Rohingya and Rumi digits are left out: they read left to right. */
const RTL = /[\u0590-\u065F\u066D-\u06EF\u06FA-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFE\u{10800}-\u{10D2F}\u{10D3A}-\u{10E5F}\u{10E7F}-\u{10FFF}\u{1E800}-\u{1EEFF}]/u;
const RTL_LETTER = /(?=\p{L})[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFE\u{10800}-\u{10FFF}\u{1E800}-\u{1EEFF}]/u;
const LETTER = /\p{L}/u;
const DIGIT = /[\p{Nd}\u{10E60}-\u{10E7E}]/u;
const FRAME = /[\u2500-\u259F]/;
const CODE = /[={};<>]/;
/** The part of a marker that goes to the right side together with right-aligned text. */
const LIST_MARKER = /(?:^|\s)((?:(?:[-*•◦❯›>●⏺]|\d+[.)])\s+)+)$/;
/** Numbered diff lines are code: they stay on the left. */
const DIFF = /\d\s+[-+]\s/;
/** List bullets, prompts, "1." and line numbers are not part of the sentence. */
const MARKER = /^(?:\s+|[^\p{L}\p{N}\s"'“‘«([{]{1,3}(?=\s)|\d+[.)](?=\s)|\d+(?=\s+[-+]\s|\s{2,}))*/u;

/** A comment stays next to its sign, on the side of the code. */
const COMMENT = /^\s*(?:\/\/|#|\/\*|--)\s/;
/** Amounts, sums and paths read left to right even with RTL text around or inside them. */
const ISLANDS = [
  /[₪$€]?[\d\u0660-\u0669\u06F0-\u06F9](?:[\d\u0660-\u0669\u06F0-\u06F9.,:\u066B\u066C]*[\d\u0660-\u0669\u06F0-\u06F9])?[%₪$€°\u066A]?(?:\s?[-+*/×÷=]\s?[₪$€]?[\d\u0660-\u0669\u06F0-\u06F9](?:[\d\u0660-\u0669\u06F0-\u06F9.,:\u066B\u066C]*[\d\u0660-\u0669\u06F0-\u06F9])?[%₪$€°\u066A]?)*/g,
  /(?<![^\s"'“(\-־])(?:https?:\/\/|~\/|\.{0,2}\/|[A-Za-z]:\\|[\w.-]+\/(?=\S*\.\w|\S*\/))[^\s"'”)]*[^\s"'”).,:;!?]/g
];
/** A line that opens with an RTL word is still English when it has this many times more English words. */
const MOSTLY_ENGLISH = 4;

export function mirrorBidiChar(chars: string): string {
  return MIRROR[chars] ?? chars;
}

function hasRtlCell(line: IBufferLine, cols: number): boolean {
  const end = Math.min(cols, line.length);
  for (let x = 0; x < end; x++) {
    const code = line.getCodePoint(x);
    if (code >= 0x590 && (code <= 0x8FF || (code >= 0xFB1D && code <= 0xFDFF) || (code >= 0xFE70 && code <= 0xFEFE) || (code >= 0x10800 && code <= 0x10FFF) || (code >= 0x1E800 && code <= 0x1EEFF))) {
      return true;
    }
  }
  return false;
}

/** `cursorX` is the cursor's buffer column when it is in this row, otherwise -1. `alignRight` is the `rightAlignRtlText` option. */
export function layoutBidiRow(line: IBufferLine, cols: number, cursorX: number, alignRight: boolean): IBidiRow | undefined {
  if (!hasRtlCell(line, cols)) {
    return undefined;
  }
  const units: IUnit[] = [];
  const cell = new CellData();
  const end = Math.min(cols, line.length);
  for (let x = 0; x < end; x++) {
    line.loadCell(x, cell);
    const width = cell.getWidth();
    if (width === 0) {
      if (units.length > 0) {
        units[units.length - 1].width = x + 1 - units[units.length - 1].col;
      }
      continue;
    }
    units.push({ col: x, width: 1, chars: cell.getChars() || ' ', fg: cell.fg, bg: cell.bg, ext: cell.hasExtendedAttrs() ? cell.extended.ext : 0 });
  }

  const toLogical = new Uint16Array(cols);
  for (let x = 0; x < cols; x++) {
    toLogical[x] = x;
  }
  const row: IBidiRow = { toLogical, rtl: new Uint8Array(cols), joins: [], segments: [] };
  let changed = false;
  for (let i = 0; i < units.length;) {
    if (units[i].chars === ' ' || FRAME.test(units[i].chars)) {
      i++;
      continue;
    }
    // A segment ends at a table border or a gap of three spaces.
    let last = i;
    let j = i + 1;
    for (; j < units.length && j - last <= 3 && !FRAME.test(units[j].chars); j++) {
      if (units[j].chars !== ' ') {
        last = j;
      }
    }
    // Text alone in its row goes to the right side; tables and columns stay where they are.
    const alone = alignRight && row.segments.length === 0 && units.every((unit, k) => k >= i && k <= last ? !FRAME.test(unit.chars) : unit.chars === ' ');
    changed = layoutSegment(units, i, last + 1, cursorX, row, alone) || changed;
    i = last + 1;
  }
  // A lone letter is an ordinary cell.
  row.joins = row.joins.filter(({ start, end }) => end - start > 1);
  return changed ? row : undefined;
}

/** Buffer column to screen column. */
export function invertRow(row: IBidiRow): Uint16Array {
  const toScreen = new Uint16Array(row.toLogical.length);
  row.toLogical.forEach((logical, x) => toScreen[logical] = x);
  return toScreen;
}

/** Keeps ligatures in the left-to-right parts of the row. `ranges` are buffer columns. */
export function addJoinedCells(row: IBidiRow, ranges: [number, number][]): void {
  if (ranges.length === 0) {
    return;
  }
  const toScreen = invertRow(row);
  for (const [from, to] of ranges) {
    let k = from;
    while (k < to && row.rtl[k] === 0 && toScreen[k] === toScreen[from] + k - from) {
      k++;
    }
    if (k === to) {
      row.joins.push({ start: toScreen[from], end: toScreen[from] + to - from, logicalStart: from, logicalEnd: to });
    }
  }
  row.joins.sort((a, b) => a.start - b.start);
}

function layoutSegment(units: IUnit[], start: number, end: number, cursorX: number, row: IBidiRow, alone: boolean): boolean {
  let text = '';
  const unitAt: number[] = [];
  for (let i = start; i < end; i++) {
    for (let k = 0; k < units[i].chars.length; k++) {
      unitAt.push(i);
    }
    text += units[i].chars;
  }
  if (!RTL.test(text)) {
    return false;
  }
  const marker = MARKER.exec(text)![0].length;
  const listMarker = LIST_MARKER.exec(text.slice(0, marker))?.[1].length ?? 0;
  const markerStart = unitAt[marker - listMarker] ?? start;
  alone &&= !COMMENT.test(text);
  const unitOf = (char: number): number => unitAt[marker + char];
  start = unitAt[marker] ?? start;
  alone &&= !DIFF.test(text.slice(0, marker));
  text = text.slice(marker);
  const base = isRtlText(text) ? 1 : 0;

  // The caret belongs on the left of right-to-left text, also after typed spaces.
  if (base === 1) {
    for (let i = end; i < units.length && units[i].chars === ' '; i++) {
      const isDrawnCaret = isInverse(units[i]) && !isInverse(units[i - 1]) && !(units[i + 1] && isInverse(units[i + 1]));
      if (units[i].col === cursorX || isDrawnCaret) {
        end = i + 1;
        break;
      }
    }
  }

  const kinds = classify(units, start, end);
  const islands = findIslands(units, start, end, text, unitOf);
  const outer = kinds.slice();
  for (const [from, to] of islands) {
    outer.fill(kinds.slice(from - start, to - start).some(kind => kind === Kind.LTR || kind === Kind.RTL) ? Kind.LTR : Kind.NUMBER, from - start, to - start);
  }
  const levels = resolveLevels(units, start, outer, base);
  if (base === 0 && CODE.test(text)) {
    // In code, the quotes and signs between two RTL pieces stay where they are.
    for (let i = 0; i < kinds.length;) {
      let j = i;
      let sign = false;
      while (j < kinds.length && kinds[j] === Kind.NEUTRAL) {
        sign ||= units[start + j].chars !== ' ';
        j++;
      }
      if (sign) {
        levels.fill(0, i, j);
      }
      i = Math.max(j, i + 1);
    }
  }
  for (const [from, to] of islands) {
    let lastRtl = -1;
    for (let i = from; i < to; i++) {
      const isRtl = kinds[i - start] === Kind.RTL;
      levels[i - start] = Math.max(levels[i - start] & 2, base * 2) + (isRtl ? 1 : 0);
      if (isRtl) {
        // Spaces and marks between two RTL words belong to them.
        if (lastRtl !== -1 && units.slice(lastRtl + 1, i).every(({ chars }) => /^[ "'-]$/.test(chars))) {
          levels.fill(levels[i - start], lastRtl + 1 - start, i - start);
        }
        lastRtl = i;
      }
    }
  }
  const order: number[] = [];
  for (let i = start; i < end; i++) {
    order.push(i);
  }
  for (let level = 3; level >= 1; level--) {
    for (let i = 0; i < order.length;) {
      if (levels[order[i] - start] < level) {
        i++;
        continue;
      }
      let j = i;
      while (j < order.length && levels[order[j] - start] >= level) {
        j++;
      }
      order.splice(i, j - i, ...order.slice(i, j).reverse());
      i = j;
    }
  }

  let x = units[start].col;
  if (base === 1) {
    const from = x;
    const to = units[end - 1].col + units[end - 1].width;
    if (alone) {
      // The indent is mirrored, so lists and their wrapped lines stay aligned.
      const right = row.toLogical.length - units[markerStart].col;
      // A full line gives its spare indent to the other side.
      let pulled = markerStart;
      while (pulled > 0 && units[pulled - 1].chars === ' ' && to - (units[markerStart].col - units[pulled].col) > right && (pulled < 2 || units[pulled - 2].chars === ' ')) {
        pulled--;
      }
      let blanks = end;
      while (blanks < units.length && units[blanks].col < right) {
        order.splice(blanks - end, 0, blanks);
        blanks++;
      }
      // The sign is read from the right too, with the digits of "12." in order.
      for (let i = start - 1; i >= markerStart;) {
        let first = i;
        while (first > markerStart && DIGIT.test(units[i].chars) && DIGIT.test(units[first - 1].chars)) {
          first--;
        }
        for (let k = first; k <= i; k++) {
          order.push(k);
        }
        i = first - 1;
      }
      for (let i = pulled; i < markerStart; i++) {
        order.push(i);
      }
      x = units[pulled].col;
    }
    const shift = alone ? x + order.slice(0, order.findIndex(i => i < end)).reduce((sum, i) => sum + units[i].width, 0) : from;
    row.segments.push([shift, shift + to - from, from, to]);
  }
  let join: IBidiJoin | undefined;
  let previous: IUnit | undefined;
  for (const index of order) {
    const unit = units[index];
    const rtl = index < start ? MIRROR[unit.chars] !== undefined : levels[index - start] % 2 === 1;
    for (let k = 0; k < unit.width; k++) {
      row.toLogical[x + k] = unit.col + k;
      row.rtl[unit.col + k] = rtl ? 1 : 0;
    }
    // Whole words are drawn at once, so letters get the font's own spacing.
    if (rtl && kinds[index - start] === Kind.RTL) {
      if (join && previous && previous.col === unit.col + unit.width && previous.fg === unit.fg && previous.bg === unit.bg && previous.ext === unit.ext) {
        join.end = x + unit.width;
        join.logicalStart = unit.col;
      } else {
        join = { start: x, end: x + unit.width, logicalStart: unit.col, logicalEnd: unit.col + unit.width };
        row.joins.push(join);
      }
    } else {
      join = undefined;
    }
    previous = unit;
    x += unit.width;
  }
  return true;
}

/** Pieces that keep their own left-to-right order: amounts, sums, paths and coloured code. */
function findIslands(units: IUnit[], start: number, end: number, text: string, unitOf: (char: number) => number): [number, number][] {
  const islands: [number, number][] = [];
  const taken = new Uint8Array(end);
  const add = (from: number, to: number): void => {
    if (!taken.subarray(from, to).includes(1)) {
      taken.fill(1, from, to);
      islands.push([from, to]);
    }
  };
  for (let i = start; i < end;) {
    let j = i + 1;
    while (j < end && units[j].fg === units[i].fg && units[j].bg === units[i].bg) {
      j++;
    }
    const isColored = (units[i].fg & Attributes.CM_MASK) !== 0;
    const code = isColored ? units.slice(i, j).map(({ chars }) => chars).join('').trimEnd() : '';
    if (/^[A-Za-z$_]/.test(code) && RTL.test(code) && /[=(){};<>]/.test(code)) {
      let last = j;
      while (units[last - 1].chars === ' ') {
        last--;
      }
      add(i, last);
    }
    i = j;
  }
  for (const pattern of [ISLANDS[1], ISLANDS[0]]) {
    for (const match of text.matchAll(pattern)) {
      const from = unitOf(match.index);
      const to = unitOf(match.index + match[0].length - 1) + 1;
      // A digit inside a word like v2.5 or src/3 is part of that word.
      const before = units[from - 1]?.chars ?? ' ';
      const after = units[to]?.chars ?? ' ';
      if (pattern === ISLANDS[0] && (from > start && /[\w./\\]/.test(before) || /[\w/\\]/.test(after))) {
        continue;
      }
      add(from, to);
    }
  }
  return islands;
}

function isInverse(unit: IUnit): boolean {
  return (unit.fg & 0x4000000) !== 0;
}

function isRtlText(text: string): boolean {
  let rtlWords = 0;
  let other = 0;
  let first = 0;
  for (const word of text.split(/\s+/)) {
    if (RTL_LETTER.test(word)) {
      rtlWords++;
      first ||= 1;
    } else if (LETTER.test(word)) {
      other++;
      first ||= 2;
    }
  }
  return (first === 1 && other <= rtlWords * MOSTLY_ENGLISH) || (rtlWords >= other && rtlWords > 0 && !CODE.test(text));
}

function classify(units: IUnit[], start: number, end: number): Kind[] {
  const kinds: Kind[] = [];
  for (let i = start; i < end;) {
    if (units[i].chars === ' ') {
      kinds.push(Kind.NEUTRAL);
      i++;
      continue;
    }
    let j = i;
    let hasRtl = false;
    let hasLetter = false;
    let hasDigit = false;
    while (j < end && units[j].chars !== ' ') {
      const chars = units[j].chars;
      hasRtl ||= RTL.test(chars);
      hasLetter ||= LETTER.test(chars);
      hasDigit ||= DIGIT.test(chars);
      j++;
    }
    if (hasRtl) {
      for (let k = i; k < j; k++) {
        const chars = units[k].chars;
        kinds.push(RTL.test(chars) ? Kind.RTL : LETTER.test(chars) ? Kind.LTR : DIGIT.test(chars) ? Kind.NUMBER : Kind.NEUTRAL);
      }
      keepInnerRunsWhole(units, kinds, i, j, start);
    } else if (hasLetter || hasDigit) {
      const [from, to] = trimPunctuation(units, i, j);
      for (let k = i; k < j; k++) {
        kinds.push(k < from || k >= to ? Kind.NEUTRAL : hasLetter ? Kind.LTR : Kind.NUMBER);
      }
    } else {
      for (let k = i; k < j; k++) {
        kinds.push(Kind.NEUTRAL);
      }
    }
    i = j;
  }
  return kinds;
}

/** In a word like ה-node_modules/x or ב-3.5 the part after the prefix stays in one piece. */
function keepInnerRunsWhole(units: IUnit[], kinds: Kind[], from: number, to: number, start: number): void {
  for (let k = from; k < to;) {
    const kind = kinds[k - start];
    if (kind !== Kind.LTR && kind !== Kind.NUMBER) {
      k++;
      continue;
    }
    let last = k;
    let latin = false;
    let j = k;
    for (; j < to && kinds[j - start] !== Kind.RTL; j++) {
      if (kinds[j - start] !== Kind.NEUTRAL) {
        last = j;
        latin ||= kinds[j - start] === Kind.LTR;
      }
    }
    // The slash of ב-/help opens the command; the one in קובץ/file only separates two words.
    let first = k;
    while (latin && first > from && /^[/~.@#$\\_]$/.test(units[first - 1].chars)) {
      first--;
    }
    if (first > from && kinds[first - 1 - start] === Kind.RTL) {
      first = k;
    }
    for (let m = first; m <= last; m++) {
      kinds[m - start] = latin ? Kind.LTR : Kind.NUMBER;
    }
    k = j;
  }
}

/** A path, flag or call stays whole; the sentence's own punctuation around it does not belong to it. */
function trimPunctuation(units: IUnit[], from: number, to: number): [number, number] {
  while (from < to && /^["'“”‘’«([{]$/.test(units[from].chars)) {
    from++;
  }
  while (to > from) {
    const chars = units[to - 1].chars;
    if (/^[)\]}]$/.test(chars)) {
      let depth = 0;
      for (let k = from; k < to; k++) {
        depth += units[k].chars === MIRROR[chars] ? 1 : units[k].chars === chars ? -1 : 0;
      }
      if (depth >= 0) {
        break;
      }
    } else if (!/^[.,:;!?"'“”‘’»…،؛؟۔]$/.test(chars)) {
      break;
    }
    to--;
  }
  return [from, to];
}

/** Both brackets or quotes of a pair go the same way, so "pull request (PR)" stays whole (UAX #9 rule N0). */
function pairBrackets(units: IUnit[], start: number, kinds: Kind[], base: number): void {
  const own = base === 1 ? Kind.RTL : Kind.LTR;
  const other = base === 1 ? Kind.LTR : Kind.RTL;
  const direction = (kind: Kind): Kind => kind === Kind.NUMBER ? Kind.RTL : kind;
  const pairs: [number, number][] = [];
  const open: number[] = [];
  let quote = -1;
  for (let i = 0; i < kinds.length; i++) {
    const chars = units[start + i].chars;
    if (kinds[i] !== Kind.NEUTRAL) {
      continue;
    }
    if (chars === '"') {
      // The mark inside ש"ח is part of the word, not a quote.
      if (kinds[i - 1] === Kind.RTL && kinds[i + 1] === Kind.RTL) {
        continue;
      }
      if (quote === -1) {
        quote = i;
      } else {
        pairs.push([quote, i]);
        quote = -1;
      }
    } else if (/^[([{]$/.test(chars)) {
      open.push(i);
    } else if (/^[)\]}]$/.test(chars)) {
      let at = open.length - 1;
      while (at >= 0 && units[start + open[at]].chars !== MIRROR[chars]) {
        at--;
      }
      if (at !== -1) {
        pairs.push([open[at], i]);
        open.length = at;
      }
    }
  }
  for (const [from, to] of pairs.sort((a, b) => a[0] - b[0])) {
    const inside = kinds.slice(from + 1, to).map(direction);
    let k = from - 1;
    while (k >= 0 && kinds[k] === Kind.NEUTRAL) {
      k--;
    }
    if (inside.includes(own)) {
      kinds[from] = kinds[to] = own;
    } else if (inside.includes(other)) {
      kinds[from] = kinds[to] = k >= 0 && direction(kinds[k]) === other ? other : own;
      // The question mark of "really?" is part of the quote.
      for (let i = from + 1; i < to; i++) {
        kinds[i] = kinds[i] === Kind.NEUTRAL ? other : kinds[i];
      }
    }
  }
}

function resolveLevels(units: IUnit[], start: number, kinds: Kind[], base: number): number[] {
  // A number after an English word belongs to it ("Opus 5").
  let strong = base === 1 ? Kind.RTL : Kind.LTR;
  const resolved = kinds.map(kind => {
    if (kind === Kind.LTR || kind === Kind.RTL) {
      strong = kind;
    }
    return kind === Kind.NUMBER && strong === Kind.LTR ? Kind.LTR : kind;
  });
  pairBrackets(units, start, resolved, base);
  const levels: number[] = new Array(kinds.length);
  const side = (kind: Kind): number => kind === Kind.LTR ? 0 : 1;
  for (let i = 0; i < resolved.length;) {
    if (resolved[i] !== Kind.NEUTRAL) {
      levels[i] = resolved[i] === Kind.RTL ? 1 : resolved[i] === Kind.NUMBER ? 2 : base * 2;
      i++;
      continue;
    }
    let j = i;
    while (j < resolved.length && resolved[j] === Kind.NEUTRAL) {
      j++;
    }
    const before = i === 0 ? base : side(resolved[i - 1]);
    const after = j === resolved.length ? base : side(resolved[j]);
    const direction = before === after ? before : base;
    levels.fill(direction === 1 ? 1 : base * 2, i, j);
    i = j;
  }
  return levels;
}

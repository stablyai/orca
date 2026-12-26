import { ILookupTreeEntry, ILookupTree } from '../types';
import { ISubstitutionLookupRecord, Lookup } from '../tables';

import { getIndividualSubstitutionGlyph } from './substitution';

export interface IEntryMeta {
  entry: ILookupTreeEntry;
  substitutions: (number | null)[];
}

export function processInputPosition(
  glyphs: (number | [number, number])[],
  position: number,
  currentEntries: IEntryMeta[],
  lookupRecords: ISubstitutionLookupRecord[],
  lookups: Lookup[]
): IEntryMeta[] {
  const nextEntries: IEntryMeta[] = [];
  for (const currentEntry of currentEntries) {
    currentEntry.entry.forward ??= {
      individual: {},
      range: []
    };
    for (const glyph of glyphs) {
      nextEntries.push(...getInputTree(
        currentEntry.entry.forward,
        lookupRecords,
        lookups,
        position,
        glyph
      ).map(({ entry, substitution }) => ({
        entry,
        substitutions: [...currentEntry.substitutions, substitution]
      })));
    }
  }

  return nextEntries;
}

export function processLookaheadPosition(
  glyphs: (number | [number, number])[],
  currentEntries: IEntryMeta[]
): IEntryMeta[] {
  const nextEntries: IEntryMeta[] = [];
  const processedEntries = new Set<ILookupTreeEntry>();

  for (const currentEntry of currentEntries) {
    if (processedEntries.has(currentEntry.entry)) {
      continue;
    }
    processedEntries.add(currentEntry.entry);

    currentEntry.entry.forward ??= {
      individual: {},
      range: []
    };

    let sharedEntry: ILookupTreeEntry | null = null;
    for (const glyph of glyphs) {
      if (Array.isArray(glyph)) {
        const existing = currentEntry.entry.forward.range.find(item => item.range[0] === glyph[0] && item.range[1] === glyph[1]);
        if (existing) {
          sharedEntry = existing.entry;
        }
      } else if (currentEntry.entry.forward.individual[glyph]) {
        sharedEntry = currentEntry.entry.forward.individual[glyph];
      }
    }
    sharedEntry ??= {};

    for (const glyph of glyphs) {
      if (Array.isArray(glyph)) {
        if (!currentEntry.entry.forward.range.some(item => item.range[0] === glyph[0] && item.range[1] === glyph[1])) {
          currentEntry.entry.forward.range.push({
            entry: sharedEntry,
            range: glyph
          });
        }
      } else {
        currentEntry.entry.forward.individual[glyph] ??= sharedEntry;
      }
    }

    nextEntries.push({
      entry: sharedEntry,
      substitutions: currentEntry.substitutions
    });
  }

  return nextEntries;
}

export function processBacktrackPosition(
  glyphs: (number | [number, number])[],
  currentEntries: IEntryMeta[]
): IEntryMeta[] {
  const nextEntries: IEntryMeta[] = [];
  const processedEntries = new Set<ILookupTreeEntry>();

  for (const currentEntry of currentEntries) {
    if (processedEntries.has(currentEntry.entry)) {
      continue;
    }
    processedEntries.add(currentEntry.entry);

    currentEntry.entry.reverse ??= {
      individual: {},
      range: []
    };

    let sharedEntry: ILookupTreeEntry | null = null;
    for (const glyph of glyphs) {
      if (Array.isArray(glyph)) {
        const existing = currentEntry.entry.reverse.range.find(item => item.range[0] === glyph[0] && item.range[1] === glyph[1]);
        if (existing) {
          sharedEntry = existing.entry;
        }
      } else if (currentEntry.entry.reverse.individual[glyph]) {
        sharedEntry = currentEntry.entry.reverse.individual[glyph];
      }
    }
    sharedEntry ??= {};

    for (const glyph of glyphs) {
      if (Array.isArray(glyph)) {
        if (!currentEntry.entry.reverse.range.some(item => item.range[0] === glyph[0] && item.range[1] === glyph[1])) {
          currentEntry.entry.reverse.range.push({
            entry: sharedEntry,
            range: glyph
          });
        }
      } else {
        currentEntry.entry.reverse.individual[glyph] ??= sharedEntry;
      }
    }

    nextEntries.push({
      entry: sharedEntry,
      substitutions: currentEntry.substitutions
    });
  }

  return nextEntries;
}

export function getInputTree(tree: ILookupTree, substitutions: ISubstitutionLookupRecord[], lookups: Lookup[], inputIndex: number, glyphId: number | [number, number]): { entry: ILookupTreeEntry, substitution: number | null }[] {
  const result: { entry: ILookupTreeEntry, substitution: number | null }[] = [];
  if (!Array.isArray(glyphId)) {
    const entry = tree.individual[glyphId] ?? (tree.individual[glyphId] = {});
    result.push({
      entry,
      substitution: getSubstitutionAtPosition(substitutions, lookups, inputIndex, glyphId)
    });
  } else {
    const subs = getSubstitutionAtPositionRange(substitutions, lookups, inputIndex, glyphId);
    for (const [range, substitution] of subs) {
      let entry: ILookupTreeEntry;
      if (Array.isArray(range)) {
        const existing = tree.range.find(item => item.range[0] === range[0] && item.range[1] === range[1]);
        if (existing) {
          entry = existing.entry;
        } else {
          entry = {};
          tree.range.push({ range, entry });
        }
      } else {
        entry = tree.individual[range] ?? (tree.individual[range] = {});
      }
      result.push({ entry, substitution });
    }
  }

  return result;
}

function getSubstitutionAtPositionRange(substitutions: ISubstitutionLookupRecord[], lookups: Lookup[], index: number, range: [number, number]): Map<number | [number, number], number | null> {
  const result = new Map<number | [number, number], number | null>();
  let start = range[0];
  let current = getSubstitutionAtPosition(substitutions, lookups, index, start);
  let search = range[0] + 1;
  while (search < range[1]) {
    const next = getSubstitutionAtPosition(substitutions, lookups, index, search);
    if (next !== current) {
      result.set(search - start <= 1 ? start : [start, search], current);
      start = search;
      current = next;
    }
    search++;
  }
  result.set(search - start <= 1 ? start : [start, search], current);
  return result;
}

function getSubstitutionAtPosition(substitutions: ISubstitutionLookupRecord[], lookups: Lookup[], index: number, glyphId: number): number | null {
  let glyph = glyphId;
  let changed = false;
  for (const substitution of substitutions.filter(s => s.sequenceIndex === index)) {
    const lookup = lookups[substitution.lookupListIndex] as Lookup.IType1 | undefined;
    if (!lookup?.subtables) {
      continue;
    }
    for (const substitutionTable of lookup.subtables) {
      const sub = getIndividualSubstitutionGlyph(
        substitutionTable,
        glyph
      );

      if (sub !== null) {
        glyph = sub;
        changed = true;
        break;
      }
    }
  }

  return changed ? glyph : null;
}

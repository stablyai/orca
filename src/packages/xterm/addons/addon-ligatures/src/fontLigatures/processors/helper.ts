import { ILookupTreeEntry, ILookupTree } from '../types';
import { ISubstitutionLookupRecord, Lookup } from '../tables';

import { getIndividualSubstitutionGlyph, getRangeSubstitutionGlyphs } from './substitution';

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

function processContextPosition(
  glyphs: (number | [number, number])[],
  currentEntries: IEntryMeta[],
  direction: 'forward' | 'reverse'
): IEntryMeta[] {
  const nextEntries: IEntryMeta[] = [];
  const processedEntries = new Set<ILookupTreeEntry>();

  for (const currentEntry of currentEntries) {
    // Skip if we've already processed this entry object
    if (processedEntries.has(currentEntry.entry)) {
      continue;
    }
    processedEntries.add(currentEntry.entry);

    const tree = (currentEntry.entry[direction] ??= {
      individual: {},
      range: []
    });

    const distinctNext = new Set<ILookupTreeEntry>();

    for (const glyph of glyphs) {
      if (Array.isArray(glyph)) {
        const hit = tree.range.find((r) => r.range[0] === glyph[0] && r.range[1] === glyph[1]);
        if (hit) {
          distinctNext.add(hit.entry);
        } else {
          const entry: ILookupTreeEntry = {};
          tree.range.push({
            entry,
            range: glyph
          });
          distinctNext.add(entry);
        }
      } else {
        const entry = (tree.individual[glyph] ??= {});
        distinctNext.add(entry);
      }
    }

    for (const entry of distinctNext) {
      nextEntries.push({
        entry,
        substitutions: currentEntry.substitutions
      });
    }
  }

  return nextEntries;
}

export function processLookaheadPosition(
  glyphs: (number | [number, number])[],
  currentEntries: IEntryMeta[]
): IEntryMeta[] {
  return processContextPosition(glyphs, currentEntries, 'forward');
}

export function processBacktrackPosition(
  glyphs: (number | [number, number])[],
  currentEntries: IEntryMeta[]
): IEntryMeta[] {
  return processContextPosition(glyphs, currentEntries, 'reverse');
}

export function getInputTree(tree: ILookupTree, substitutions: ISubstitutionLookupRecord[], lookups: Lookup[], inputIndex: number, glyphId: number | [number, number]): { entry: ILookupTreeEntry, substitution: number | null }[] {
  const result: { entry: ILookupTreeEntry, substitution: number | null }[] = [];
  if (!Array.isArray(glyphId)) {
    const entry = (tree.individual[glyphId] ??= {});
    result.push({
      entry,
      substitution: getSubstitutionAtPosition(substitutions, lookups, inputIndex, glyphId)
    });
  } else {
    const subs = getSubstitutionAtPositionRange(substitutions, lookups, inputIndex, glyphId);
    for (const [range, substitution] of subs) {
      let entry: ILookupTreeEntry;
      if (Array.isArray(range)) {
        const hit = tree.range.find((r) => r.range[0] === range[0] && r.range[1] === range[1]);
        if (hit) {
          entry = hit.entry;
        } else {
          entry = {};
          tree.range.push({ range, entry });
        }
      } else {
        entry = (tree.individual[range] ??= {});
      }
      result.push({ entry, substitution });
    }
  }

  return result;
}

function getSubstitutionAtPositionRange(substitutions: ISubstitutionLookupRecord[], lookups: Lookup[], index: number, range: [number, number]): Map<number | [number, number], number | null> {
  const result = new Map<number | [number, number], number | null>();
  let currentStart = range[0];
  let currentSub = getSubstitutionAtPosition(substitutions, lookups, index, currentStart);
  for (let g = range[0] + 1; g < range[1]; g++) {
    const sub = getSubstitutionAtPosition(substitutions, lookups, index, g);
    if (sub !== currentSub) {
      result.set(g - currentStart <= 1 ? currentStart : [currentStart, g], currentSub);
      currentStart = g;
      currentSub = sub;
    }
  }
  result.set(range[1] - currentStart <= 1 ? currentStart : [currentStart, range[1]], currentSub);
  return result;
}

function getSubstitutionAtPosition(substitutions: ISubstitutionLookupRecord[], lookups: Lookup[], index: number, glyphId: number): number | null {
  let current = glyphId;
  let changed = false;
  for (const substitution of substitutions.filter(s => s.sequenceIndex === index)) {
    for (const substitutionTable of (lookups[substitution.lookupListIndex] as Lookup.IType1).subtables) {
      const sub = getIndividualSubstitutionGlyph(substitutionTable, current);
      if (sub !== null) {
        current = sub;
        changed = true;
        break;
      }
    }
  }

  return changed ? current : null;
}

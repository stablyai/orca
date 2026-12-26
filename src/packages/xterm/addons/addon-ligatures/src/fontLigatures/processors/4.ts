import { CoverageTable } from '../tables';
import { ILookupTree, ILookupTreeEntry } from '../types';

import { listIndividualGlyphsByIndex } from './coverage';

interface ILigatureTable {
  substFormat: number;
  coverage?: CoverageTable;
  ligatureSets?: { ligGlyph: number, components: number[] }[][];
}

export default function buildTree(table: ILigatureTable, tableIndex: number): ILookupTree {
  const result: ILookupTree = {
    individual: {},
    range: []
  };

  if (!table || table.substFormat !== 1 || !table.coverage || !table.ligatureSets) {
    return result;
  }

  for (const { glyphId, index } of listIndividualGlyphsByIndex(table.coverage)) {
    const ligatures = table.ligatureSets[index];
    if (!ligatures) {
      continue;
    }
    for (const [subIndex, ligature] of ligatures.entries()) {
      if (!ligature?.components?.length) {
        continue;
      }
      let entry: ILookupTreeEntry = result.individual[glyphId] ?? (result.individual[glyphId] = {});
      for (const component of ligature.components) {
        const forward = entry.forward ?? (entry.forward = { individual: {}, range: [] });
        entry = forward.individual[component] ?? (forward.individual[component] = {});
      }
      if (!entry.lookup) {
        const length = 1 + ligature.components.length;
        entry.lookup = {
          substitutions: [ligature.ligGlyph],
          length,
          index: tableIndex,
          subIndex,
          contextRange: [0, length]
        };
      }
    }
  }

  return result;
}

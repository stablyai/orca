import { SubstitutionTable } from '../tables';
import { ILookupTree } from '../types';

import { listIndividualGlyphsByIndex } from './coverage';

export default function buildTree(table: SubstitutionTable, tableIndex: number): ILookupTree {
  const result: ILookupTree = {
    individual: {},
    range: []
  };

  if (!table?.coverage || (table.substFormat !== 1 && table.substFormat !== 2)) {
    return result;
  }

  for (const { glyphId, index } of listIndividualGlyphsByIndex(table.coverage)) {
    const substitute = table.substFormat === 1
      ? (glyphId + table.deltaGlyphId) & 0xffff
      : table.substitute?.[index];
    if (substitute === undefined) {
      continue;
    }
    const entry = result.individual[glyphId] ?? (result.individual[glyphId] = {});
    entry.lookup ??= {
      substitutions: [substitute],
      length: 1,
      index: tableIndex,
      subIndex: 0,
      contextRange: [0, 0]
    };
  }

  return result;
}

import { IFlattenedLookupTree, ILookupResult } from './types';

function isHigherPriority(candidate: ILookupResult, current: ILookupResult): boolean {
  if (candidate.index !== current.index) {
    return candidate.index < current.index;
  }
  const candidateSubtable = candidate.subtableIndex ?? 0;
  const currentSubtable = current.subtableIndex ?? 0;
  if (candidateSubtable !== currentSubtable) {
    return candidateSubtable < currentSubtable;
  }
  return candidate.subIndex < current.subIndex;
}

export default function walkTree(tree: IFlattenedLookupTree, sequence: number[], startIndex: number, index: number): ILookupResult | undefined {
  const glyphId = sequence[index];
  const subtree = tree[glyphId];
  if (!subtree) {
    return undefined;
  }

  let lookup = subtree.lookup;
  if (subtree.reverse) {
    const reverseLookup = walkReverse(subtree.reverse, sequence, startIndex);

    if (
      (!lookup && reverseLookup) ||
      (reverseLookup && lookup && isHigherPriority(reverseLookup, lookup))
    ) {
      lookup = reverseLookup;
    }
  }

  if (++index >= sequence.length || !subtree.forward) {
    return lookup;
  }

  const forwardLookup = walkTree(subtree.forward, sequence, startIndex, index);

  if (
    (!lookup && forwardLookup) ||
    (forwardLookup && lookup && isHigherPriority(forwardLookup, lookup))
  ) {
    lookup = forwardLookup;
  }

  return lookup;
}

function walkReverse(tree: IFlattenedLookupTree, sequence: number[], index: number): ILookupResult | undefined {
  let subtree = tree[sequence[--index]];
  let lookup: ILookupResult | undefined = subtree && subtree.lookup;
  while (subtree) {
    if (
      (!lookup && subtree.lookup) ||
      (subtree.lookup && lookup && isHigherPriority(subtree.lookup, lookup))
    ) {
      lookup = subtree.lookup;
    }

    if (--index < 0 || !subtree.reverse) {
      break;
    }

    subtree = subtree.reverse[sequence[index]];
  }

  return lookup;
}

import type { GridDiff } from './serialize-grid-cell-descriptors'

type SerializeCheckResult = {
  stepIndex: number
  /** Per serialize variant: some line in the serialized range is wider than the grid. */
  overlong: boolean[]
  /** Per serialize variant: a blank background-colored row follows the last row with text. */
  trailingBackgroundRows: boolean[]
  /** outputs[serializerName][variant] */
  outputs: Record<string, string[]>
  /** First replayed-state diff per serializer (cells, cursor, buffer, modes); null = faithful. */
  gridDiff: Record<string, GridDiff | null>
  /** Track isWrapped metadata separately from the current painted grid. */
  wrapDiff: Record<string, GridDiff | null>
  clippedWideCells: number
}

type Verdict = 'i1-bytes-differ' | 'regression' | 'fixed' | 'both-fail' | 'new-fail'

/** Byte identity applies outside intentional overlong-line and trailing-background changes. */
function i1Applies(check: SerializeCheckResult): boolean[] {
  return check.overlong.map((overlong, v) => !overlong && !check.trailingBackgroundRows[v])
}

/** Per variant: byte identity applies, yet the bytes changed. */
function i1BytesDifferByVariant(check: SerializeCheckResult): boolean[] {
  return i1Applies(check).map(
    (applies, v) => applies && check.outputs.old![v] !== check.outputs.new![v]
  )
}

export function verdicts(check: SerializeCheckResult, differential: boolean): Verdict[] {
  const out: Verdict[] = []
  const newFail = check.gridDiff.new !== null
  if (!differential) {
    return newFail ? ['new-fail'] : []
  }
  const oldFail = check.gridDiff.old !== null
  if (i1BytesDifferByVariant(check).some(Boolean)) {
    out.push('i1-bytes-differ')
  }
  if (newFail && !oldFail) {
    out.push('regression')
  } else if (!newFail && oldFail) {
    out.push('fixed')
  } else if (newFail && oldFail) {
    out.push('both-fail')
  }
  return out
}

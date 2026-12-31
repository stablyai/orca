/** The first lifecycle sequence past `after` that no request holds. */
export function firstFreeSequence(claimed: ReadonlySet<number>, after: number): number {
  let sequence = after + 1
  while (claimed.has(sequence)) {
    sequence += 1
  }
  return sequence
}

export function isTurnStartAfterBaseline(
  evidence:
    | { kind: 'lifecycle'; workingSequence: number }
    | { kind: 'hook'; workingStartedAt: number },
  baseline: { baselineWorkingSequence: number; baselineExplicitWorkingStartedAt: number | null }
): boolean {
  return evidence.kind === 'lifecycle'
    ? evidence.workingSequence > baseline.baselineWorkingSequence
    : evidence.workingStartedAt > (baseline.baselineExplicitWorkingStartedAt ?? 0)
}

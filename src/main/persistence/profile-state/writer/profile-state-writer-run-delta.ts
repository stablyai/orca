import type { AutomationRunSegment } from './profile-state-writer-protocol'

export function serializeAutomationRun(run: unknown): string {
  const payload = JSON.stringify(run)
  if (payload === undefined) {
    throw new Error('Automation run is not serializable')
  }
  return payload
}

/** Store replaces a changed run and keeps the others' identity, so only new objects are serialized. */
export function automationRunSegments(
  base: readonly unknown[],
  runs: readonly unknown[]
): AutomationRunSegment[] {
  const baseIndex = new Map<unknown, number>()
  for (const [index, run] of base.entries()) {
    if (!baseIndex.has(run)) {
      baseIndex.set(run, index)
    }
  }
  const segments: AutomationRunSegment[] = []
  let copy: [number, number] | undefined
  for (const run of runs) {
    const index = baseIndex.get(run)
    if (index === undefined) {
      copy = undefined
      segments.push(serializeAutomationRun(run))
    } else if (copy && copy[0] + copy[1] === index) {
      copy[1]++
    } else {
      copy = [index, 1]
      segments.push(copy)
    }
  }
  return segments
}

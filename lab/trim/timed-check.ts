import { trimKeptOutput as trim } from './trimmed-pending-output'

export const trimKeptOutput: typeof trim = (tail) => {
  const from = performance.now()
  let result = tail
  if (process.env.LAB_PAUSE) {
    while (performance.now() - from < 4) {
      // Waits.
    }
  } else {
    result = trim(tail)
  }
  const lab = globalThis as unknown as { labChecks: unknown[] }
  lab.labChecks.push({ ms: performance.now() - from, trimmed: result !== tail })
  return result
}

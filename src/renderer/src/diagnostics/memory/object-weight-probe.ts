import { BYTES_OBJECT_BASE, BYTES_SLOT, collectionTableBytes, leafBytes } from './heap-value-costs'

const OBJECT_PROBE_KEYS = 8

type ProbeBudget = { probesLeft: number }

function fieldWeight(field: unknown, budget: ProbeBudget | null, nest: boolean): number {
  const shallow = (value: unknown): number =>
    leafBytes(value) ??
    collectionTableBytes(value) ??
    (nest ? probeObjectBytes(value, budget, false) : BYTES_OBJECT_BASE)
  // Why: a row's bytes often sit in an array field (message parts), which its table alone hides.
  return Array.isArray(field) && field.length > 0
    ? field.length * (BYTES_SLOT + shallow(field[0]))
    : shallow(field)
}

/**
 * Weighs an object by its first fields, scaled to its key count, so a wrapper around a big array
 * weighs as the array does; `nest` looks through one more wrapper. V8 lists every key before the
 * first iteration, so a budgeted probe is charged per key, not per field read.
 */
export function probeObjectBytes(value: unknown, budget: ProbeBudget | null, nest = true): number {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: callers pass only non-null objects that are not arrays, Maps, Sets or buffer views.
  const record = value as Record<string, unknown>
  let fieldBytes = 0
  let read = 0
  let keys = 0
  try {
    for (const key in record) {
      keys += 1
      if (read >= OBJECT_PROBE_KEYS) {
        if (budget && keys >= budget.probesLeft) {
          break
        }
        continue
      }
      if (Object.hasOwn(record, key)) {
        const field = record[key]
        read += 1
        fieldBytes += BYTES_SLOT + fieldWeight(field, budget, nest)
      }
    }
  } catch {
    // A throwing getter leaves this child at the weight read so far.
  }
  if (budget) {
    budget.probesLeft -= Math.max(keys, 1)
  }
  const bytes = BYTES_OBJECT_BASE + (read > 0 ? (fieldBytes / read) * Math.max(keys, read) : 0)
  return Number.isFinite(bytes) ? bytes : BYTES_OBJECT_BASE
}

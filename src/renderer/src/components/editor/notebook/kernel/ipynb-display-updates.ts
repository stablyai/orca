import type { KernelOutputType } from '../../../../../../shared/editor/notebooks/notebook-kernel-types'
import { createStringListFingerprinter } from '../../../../../../shared/text/string-fingerprint'
import { isPlainRecord } from '../../../../../../shared/validation/plain-record'
import { parseIpynbOutput, type IpynbCell, type IpynbOutput } from '../document/ipynb-parse'
import { outputSize, remainingOutputChars } from './ipynb-kernel-output-budget'
import { applyKernelOutput, toStoredOutputs, type NotebookOutput } from './ipynb-kernel-outputs'
import { updateSession, type CellRun, type NotebookKernelSession } from './ipynb-kernel-store'

type DisplaySlot = {
  index: number
  id: string
  fingerprint: string
  size: number
  replacement?: NotebookOutput
}

/** Where a committed run's updatable displays are, without the original images or text. */
export type CommittedDisplays = {
  slots: DisplaySlot[]
  /** Characters the slots may use together within the cell's output budget. */
  capacity: number
}

const FINGERPRINT_CHARS = 2048

/** Reads a bounded sample, since one display can hold 16 MB. */
function fingerprint(output: IpynbOutput | undefined): string {
  if (output?.kind !== 'display') {
    return ''
  }
  const sample = createStringListFingerprinter()
  let budget = FINGERPRINT_CHARS
  const add = (value: unknown): void => {
    if (typeof value === 'object' && value !== null) {
      budget = Math.max(0, budget - 1)
      const entries = Array.isArray(value) ? value : Object.entries(value)
      sample.push(String(entries.length))
      for (const entry of entries) {
        if (budget === 0) {
          break
        }
        add(entry)
      }
      return
    }
    const text = String(value)
    const edge = Math.min(text.length, Math.ceil(budget / 2))
    sample.push(String(text.length))
    sample.push(text.slice(0, edge))
    sample.push(text.slice(text.length - edge))
    budget = Math.max(0, budget - text.length - 1)
  }
  add(output.outputType)
  for (const { mime, value } of output.items) {
    add(mime)
    add(value)
  }
  return sample.digest()
}

function displaySlot(index: number, id: string, output: NotebookOutput): DisplaySlot {
  const parsed = parseIpynbOutput(output) ?? undefined
  return { index, id, fingerprint: fingerprint(parsed), size: outputSize(output) }
}

function committedDisplays(
  { displays, outputs }: CellRun,
  stored: NotebookOutput[] | undefined
): CommittedDisplays | undefined {
  if (displays) {
    const slots = displays.slots
      .filter(({ id }) => id)
      .map(({ replacement, ...slot }) =>
        replacement && stored?.[slot.index] === replacement
          ? displaySlot(slot.index, slot.id, replacement)
          : slot
      )
    return slots.length ? { ...displays, slots } : undefined
  }
  const slots = outputs.flatMap((output, index) => {
    const id = isPlainRecord(output.transient) ? output.transient.display_id : undefined
    return typeof id === 'string' && id ? [displaySlot(index, id, output)] : []
  })
  return slots.length
    ? { slots, capacity: usedChars(slots) + remainingOutputChars(outputs) }
    : undefined
}

function usedChars(slots: DisplaySlot[]): number {
  return slots.reduce(
    (total, { size, replacement }) => total + (replacement ? outputSize(replacement) : size),
    0
  )
}

/** `stored` holds the outputs the document took, if it took any. */
export function markRunCommitted(filePath: string, key: string, stored?: NotebookOutput[]): void {
  updateSession(filePath, ({ runs }) => {
    const run = runs[key]
    return run
      ? {
          runs: {
            ...runs,
            [key]: {
              ...run,
              outputs: [],
              displays: committedDisplays(run, stored),
              committed: true
            }
          }
        }
      : {}
  })
}

type Runs = NotebookKernelSession['runs']

/** Ids end with their kernel; replacements still waiting for the document are kept. */
export function resetNotebookDisplays(runs: Runs): Runs {
  const reset = { ...runs }
  for (const [key, run] of Object.entries(runs)) {
    if (run.displays) {
      const slots = run.displays.slots
        .filter((slot) => slot.replacement)
        .map((slot) => ({ ...slot, id: '' }))
      reset[key] = { ...run, displays: slots.length ? { ...run.displays, slots } : undefined }
    } else if (run.outputs.some((output) => output.transient)) {
      reset[key] = { ...run, outputs: toStoredOutputs(run.outputs) }
    }
  }
  return reset
}

/** Jupyter display IDs belong to a kernel, not to the cell issuing the update. */
export function applyNotebookOutput(
  runs: Runs,
  active: string,
  type: KernelOutputType,
  content: NotebookOutput
): Runs {
  if (type !== 'update_display_data') {
    const next = applyKernelOutput(runs[active], type, content)
    return next === runs[active] ? runs : { ...runs, [active]: next }
  }
  const id = isPlainRecord(content.transient) ? content.transient.display_id : undefined
  if (typeof id !== 'string' || !id) {
    return runs
  }
  let next = runs
  const replacement = {
    output_type: 'display_data',
    data: content.data ?? {},
    metadata: content.metadata ?? {}
  }
  for (const [key, run] of Object.entries(runs)) {
    let updated = run
    if (!run.displays) {
      updated = applyKernelOutput(run, 'update_display_data', content)
    } else if (run.displays.slots.some((slot) => slot.id === id)) {
      const slots = run.displays.slots.map((slot) =>
        slot.id === id ? { ...slot, replacement } : slot
      )
      if (usedChars(slots) <= run.displays.capacity) {
        updated = { ...run, displays: { ...run.displays, slots }, committed: false }
      }
    }
    if (updated !== run) {
      if (next === runs) {
        next = { ...runs }
      }
      next[key] = updated
    }
  }
  return next
}

/** Replaces only displays the document still holds as Orca wrote them, never edited or cleared ones. */
function replaceDisplays<T>(
  cell: IpynbCell,
  run: CellRun,
  outputs: T[],
  convert: (replacement: NotebookOutput) => T | null
): T[] {
  if (cell.executionCount !== run.executionCount) {
    return outputs
  }
  let replaced = outputs
  for (const { index, replacement, fingerprint: expected } of run.displays?.slots ?? []) {
    const output = replacement && convert(replacement)
    if (output && fingerprint(cell.outputs[index]) === expected) {
      replaced = replaced === outputs ? outputs.slice() : replaced
      replaced[index] = output
    }
  }
  return replaced
}

/** A committed cell with the replacements its document does not have yet. */
export function withPendingDisplays(cell: IpynbCell, run: CellRun): IpynbCell {
  return { ...cell, outputs: replaceDisplays(cell, run, cell.outputs, parseIpynbOutput) }
}

/** The outputs to store for a committed cell, or null when the document keeps its own. */
export function patchStoredDisplays(
  rawCell: unknown,
  cell: IpynbCell,
  run: CellRun
): NotebookOutput[] | null {
  if (
    !isPlainRecord(rawCell) ||
    !Array.isArray(rawCell.outputs) ||
    !rawCell.outputs.every(isPlainRecord) ||
    rawCell.outputs.length !== cell.outputs.length
  ) {
    return null
  }
  const outputs = replaceDisplays(cell, run, rawCell.outputs, (replacement) => replacement)
  return outputs === rawCell.outputs ? null : outputs
}

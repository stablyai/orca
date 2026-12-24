import type { KernelOutputType } from '../../../../../../shared/editor/notebooks/notebook-kernel-types'
import { fingerprintString } from '../../../../../../shared/text/string-fingerprint'
import { isPlainRecord } from '../../../../../../shared/validation/plain-record'
import { parseIpynbOutput, type IpynbOutput } from '../document/ipynb-parse'
import { fitDisplayUpdateBudget } from './ipynb-kernel-output-budget'
import { applyKernelOutput, toStoredOutputs, type NotebookOutput } from './ipynb-kernel-outputs'
import { updateSession, type CellRun, type NotebookKernelSession } from './ipynb-kernel-store'

// Keep only routing information after a commit, not the original images or text.
export type DisplaySlot = {
  index: number
  id: string
  fingerprint: string
  replacement?: NotebookOutput
}

function fingerprint(output: NotebookOutput): string {
  return fingerprintString(JSON.stringify([output.data, output.metadata]))
}

function committedDisplays(run: CellRun): DisplaySlot[] | undefined {
  if (run.displays) {
    return run.displays.map(({ index, id, fingerprint: previous, replacement }) => ({
      index,
      id,
      fingerprint: replacement ? fingerprint(replacement) : previous
    }))
  }
  const slots: DisplaySlot[] = []
  for (const [index, output] of run.outputs.entries()) {
    const id = isPlainRecord(output.transient) ? output.transient.display_id : undefined
    if (typeof id === 'string' && id) {
      slots.push({ index, id, fingerprint: fingerprint(output) })
    }
  }
  return slots.length ? slots : undefined
}

export function markRunCommitted(filePath: string, key: string): void {
  updateSession(filePath, ({ runs }) => {
    const run = runs[key]
    return run
      ? {
          runs: {
            ...runs,
            [key]: { ...run, outputs: [], displays: committedDisplays(run), committed: true }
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
      const pending = run.displays.filter((slot) => slot.replacement)
      reset[key] = {
        ...run,
        displays: pending.length ? pending.map((slot) => ({ ...slot, id: '' })) : undefined
      }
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
    } else if (run.displays.some((slot) => slot.id === id)) {
      const displays = run.displays.map((slot) =>
        slot.id === id ? { ...slot, replacement } : slot
      )
      const pending = displays.flatMap((slot) => (slot.replacement ? [slot.replacement] : []))
      if (fitDisplayUpdateBudget([], pending) === pending) {
        updated = { ...run, displays, committed: false }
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

/** A committed cell's outputs with the replacements its document does not have yet. */
export function withPendingDisplays(
  outputs: IpynbOutput[],
  displays: DisplaySlot[]
): IpynbOutput[] {
  const shown = outputs.slice()
  for (const { index, replacement } of displays) {
    const stored = shown[index]
    if (replacement && stored?.kind === 'display' && stored.outputType === 'display_data') {
      shown[index] = parseIpynbOutput(replacement) ?? stored
    }
  }
  return shown
}

/** Resolve slots against today's cell. Never restore cleared outputs or replace unrelated streams. */
export function patchStoredDisplays(
  cell: unknown,
  run: CellRun,
  key: string
): NotebookOutput[] | null {
  if (
    !isPlainRecord(cell) ||
    cell.cell_type !== 'code' ||
    cell.id !== key ||
    cell.execution_count !== run.executionCount ||
    !Array.isArray(cell.outputs) ||
    !cell.outputs.every(isPlainRecord)
  ) {
    return null
  }
  const outputs = cell.outputs.slice()
  let changed = false
  for (const { index, replacement, fingerprint: expected } of run.displays ?? []) {
    if (
      replacement &&
      outputs[index]?.output_type === 'display_data' &&
      fingerprint(outputs[index]) === expected
    ) {
      outputs[index] = replacement
      changed = true
    }
  }
  return changed ? fitDisplayUpdateBudget(cell.outputs, outputs) : null
}

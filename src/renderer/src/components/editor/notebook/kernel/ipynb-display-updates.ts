import type { KernelOutputType } from '../../../../../../shared/editor/notebooks/notebook-kernel-types'
import { fingerprintString } from '../../../../../../shared/text/string-fingerprint'
import { isRecord } from '../document/ipynb-parse'
import { fitDisplayUpdateBudget } from './ipynb-kernel-output-budget'
import { applyKernelOutput, toStoredOutputs, type NotebookOutput } from './ipynb-kernel-outputs'
import type { CellRun, NotebookKernelSession } from './ipynb-kernel-store'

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

export function committedDisplays(run: CellRun): DisplaySlot[] | undefined {
  if (run.displays) {
    return run.displays.map(({ index, id, fingerprint: previous, replacement }) => ({
      index,
      id,
      fingerprint: replacement ? fingerprint(replacement) : previous
    }))
  }
  const slots: DisplaySlot[] = []
  for (const [index, output] of run.outputs.entries()) {
    const id = isRecord(output.transient) ? output.transient.display_id : undefined
    if (typeof id === 'string' && id) {
      slots.push({ index, id, fingerprint: fingerprint(output) })
    }
  }
  return slots.length ? slots : undefined
}

type Runs = NotebookKernelSession['runs']

export function resetNotebookDisplays(runs: Runs): Runs {
  const reset = { ...runs }
  for (const [key, run] of Object.entries(runs)) {
    if (run.displays) {
      reset[key] = { ...run, displays: undefined, committed: true }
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
  const id = isRecord(content.transient) ? content.transient.display_id : undefined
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

/** Resolve slots against today's cell. Never restore cleared outputs or replace unrelated streams. */
export function patchStoredDisplays(
  cell: unknown,
  run: CellRun,
  key: string
): NotebookOutput[] | null {
  if (
    !isRecord(cell) ||
    cell.cell_type !== 'code' ||
    cell.id !== key ||
    cell.execution_count !== run.executionCount ||
    !Array.isArray(cell.outputs) ||
    !cell.outputs.every(isRecord)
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

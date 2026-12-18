import type React from 'react'
import { useState } from 'react'
import { ChevronRight } from 'lucide-react'
import type { TopoUninstallStep } from '../../../../../../shared/uninstall/topo-uninstall-types'
import { cn } from '@/lib/class-names'
import { getTopoUninstallStepStates } from '../../../../../../shared/uninstall/topo-uninstall-steps'
import {
  getTopoUninstallSlotKind,
  TopoUninstallStatusIcon,
  type TopoUninstallSlotKind
} from './TopoUninstallStatus'
import { topoUninstallRetryKey, type TopoUninstallModel } from './use-topo-uninstall'

/** Row grids and slots shared by every part of the uninstall list, so status icons line up. */
export const ROW_CLASS =
  'grid min-h-10 w-full grid-cols-[14px_minmax(0,1fr)_auto] items-center gap-2.5 py-1.5 text-left text-[13px]'
export const SUB_ROW_CLASS =
  'grid min-h-[30px] grid-cols-[14px_104px_minmax(0,1fr)_auto] items-center gap-2.5 text-settings-detail'
export const META_CLASS = 'justify-self-end text-right text-xs text-muted-foreground'
export const PATH_CLASS = 'break-all py-1.5 font-mono text-2xs text-muted-foreground'

export type RowsModel = Pick<
  TopoUninstallModel,
  'plan' | 'phase' | 'runningStep' | 'retrying' | 'retry'
>

export function isStepBusy(model: RowsModel, step: TopoUninstallStep): boolean {
  if (model.runningStep === step) {
    return true
  }
  const prefix = topoUninstallRetryKey(step)
  return [...model.retrying].some((key) => key === prefix || key.startsWith(`${prefix}:`))
}

/** Before the run a row shows what it will remove; from then on the slot shows progress. */
export function RowSlot({
  model,
  step,
  meta,
  detail
}: {
  model: RowsModel
  /** Several steps when one row stands for all of them. */
  step: TopoUninstallStep | readonly TopoUninstallStep[]
  meta: React.ReactNode
  detail?: string | null
}): React.JSX.Element {
  const plan = model.plan
  if (model.phase === 'idle' || !plan) {
    return <span className={META_CLASS}>{meta}</span>
  }
  const steps = typeof step === 'string' ? [step] : step
  const kind = getTopoUninstallSlotKind(
    steps.flatMap((each) => getTopoUninstallStepStates(plan, each)),
    steps.some((each) => isStepBusy(model, each))
  )
  return (
    <span className="flex justify-self-end">
      <TopoUninstallStatusIcon kind={kind} detail={detail} />
    </span>
  )
}

export function ExpandableRow({
  expanded,
  onToggle,
  label,
  slot
}: {
  expanded: boolean
  onToggle: () => void
  label: React.ReactNode
  slot: React.ReactNode
}): React.JSX.Element {
  return (
    <button
      type="button"
      aria-expanded={expanded}
      onClick={onToggle}
      className={cn(
        ROW_CLASS,
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50'
      )}
    >
      <span className="col-span-2 flex min-w-0 flex-wrap items-center gap-1.5">
        {label}
        <ChevronRight
          aria-hidden="true"
          className={cn(
            'size-3.5 shrink-0 text-muted-foreground transition-transform',
            expanded && 'rotate-90'
          )}
        />
      </span>
      {slot}
    </button>
  )
}

export function SimpleRow({
  icon,
  label,
  slot
}: {
  icon: React.ReactNode
  label: React.ReactNode
  slot: React.ReactNode
}): React.JSX.Element {
  return (
    <div className={ROW_CLASS}>
      <span className="flex text-muted-foreground">{icon}</span>
      <span className="min-w-0">{label}</span>
      {slot}
    </div>
  )
}

export function SubRowSlot({
  kind,
  detail,
  action
}: {
  kind: TopoUninstallSlotKind
  detail: string | null
  action: React.ReactNode
}): React.JSX.Element {
  return (
    <span className="flex items-center gap-2 justify-self-end">
      {kind === 'problem' ? action : null}
      <TopoUninstallStatusIcon kind={kind} detail={detail} />
    </span>
  )
}

export function useAutoExpand(hasProblem: boolean): [boolean, () => void] {
  // Null follows the rows: a list with a problem opens itself until the user toggles it.
  const [choice, setChoice] = useState<boolean | null>(null)
  const expanded = choice ?? hasProblem
  return [expanded, () => setChoice(!expanded)]
}

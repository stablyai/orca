import { useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { formatMib } from '../../../../shared/orchestration/hosts/host-resources-contract'
import type {
  FleetHost,
  FleetPool,
  FleetProjectLimit
} from '../../../../shared/orchestration/fleet-dashboard/fleet-dashboard-contract'
import { FleetDialogFrame, FleetNumberField, readLimit } from './FleetDialogFrame'
import type { FleetActions } from './use-fleet-actions'

const MIB_PER_GIB = 1024

function gib(mib: number | null | undefined): string {
  return mib === null || mib === undefined ? '' : String(Math.round((mib / MIB_PER_GIB) * 10) / 10)
}

function text(value: number | null | undefined): string {
  return value === null || value === undefined ? '' : String(value)
}

/** The owner's worker budget on one host: RAM and CPU for this coordinator's work, and a cap. */
export function FleetBudgetDialog({
  host,
  actions
}: {
  host: FleetHost
  actions: FleetActions
}): React.JSX.Element {
  const t = useTranslate()
  const policy = host.room?.policy
  const [ram, setRam] = useState(gib(policy?.workerRamMib))
  const [cpu, setCpu] = useState(text(policy?.workerCpu))
  const [max, setMax] = useState(text(host.maxWorkers))
  const [busy, setBusy] = useState(false)
  const values = {
    workerRamMib: readLimit(ram, MIB_PER_GIB),
    workerCpu: readLimit(cpu),
    maxWorkers: readLimit(max)
  }
  const valid = Object.values(values).every((v) => v !== undefined)
  const used = host.room
    ? t('fleet.budgetDialog.used', 'Workers hold {{ram}} and {{cpu}} CPUs now.', {
        ram: formatMib(host.room.committedRamMib),
        cpu: host.room.committedCpu
      })
    : undefined
  return (
    <FleetDialogFrame
      title={t('fleet.budgetDialog.title', 'Worker budget on {{name}}', { name: host.name })}
      description={used}
      confirmLabel={t('fleet.dialog.save', 'Save')}
      busy={busy}
      disabled={!valid}
      onClose={actions.closeDialog}
      onConfirm={() => {
        setBusy(true)
        void actions
          .run('orchestration.hostSet', {
            host: host.environmentId,
            workerRamMib:
              values.workerRamMib === null ? null : Math.round(values.workerRamMib ?? 0),
            workerCpu: values.workerCpu,
            maxWorkers: values.maxWorkers === null ? null : Math.round(values.maxWorkers ?? 0)
          })
          .then(() => actions.closeDialog())
      }}
    >
      <div className="grid gap-3">
        <FleetNumberField
          label={t('fleet.budgetDialog.ram', 'Worker RAM (GiB)')}
          value={ram}
          onChange={setRam}
          hint={t('fleet.dialog.emptyNoLimit', 'Empty: no limit')}
        />
        <FleetNumberField
          label={t('fleet.budgetDialog.cpu', 'Worker CPUs')}
          value={cpu}
          onChange={setCpu}
        />
        <FleetNumberField
          label={t('fleet.budgetDialog.max', 'Workers at once')}
          value={max}
          onChange={setMax}
        />
      </div>
    </FleetDialogFrame>
  )
}

/** A pool's budget: what its running members may ask for together. */
export function FleetPoolBudgetDialog({
  pool,
  actions
}: {
  pool: FleetPool
  actions: FleetActions
}): React.JSX.Element {
  const t = useTranslate()
  const budget = pool.pool.budget
  const [cpu, setCpu] = useState(text(budget?.cpu))
  const [memory, setMemory] = useState(gib(budget?.memoryMib))
  const [pods, setPods] = useState(text(budget?.maxPods))
  const [busy, setBusy] = useState(false)
  const values = {
    cpu: readLimit(cpu),
    memoryMib: readLimit(memory, MIB_PER_GIB),
    maxPods: readLimit(pods)
  }
  const valid =
    Object.values(values).every((v) => v !== undefined) &&
    Object.values(values).some((v) => v !== null && v !== 0)
  return (
    <FleetDialogFrame
      title={t('fleet.poolBudgetDialog.title', 'Budget for pool {{name}}', {
        name: pool.pool.name
      })}
      description={t(
        'fleet.poolBudgetDialog.description',
        'The tighter of this and the namespace quota applies. At least one limit is needed.'
      )}
      confirmLabel={t('fleet.dialog.save', 'Save')}
      busy={busy}
      disabled={!valid}
      onClose={actions.closeDialog}
      onConfirm={() => {
        setBusy(true)
        const positive = (v: number | null | undefined) => (v ? v : null)
        void actions
          .run('orchestration.poolSet', {
            pool: pool.pool.name,
            budget: {
              cpu: positive(values.cpu),
              memoryMib: values.memoryMib ? Math.round(values.memoryMib) : null,
              ephemeralMib: budget?.ephemeralMib ?? null,
              maxPods: values.maxPods ? Math.round(values.maxPods) : null
            }
          })
          .then(() => actions.closeDialog())
      }}
    >
      <div className="grid gap-3">
        <FleetNumberField
          label={t('fleet.poolBudgetDialog.cpu', 'CPUs')}
          value={cpu}
          onChange={setCpu}
          hint={t('fleet.dialog.emptyNoLimit', 'Empty: no limit')}
        />
        <FleetNumberField
          label={t('fleet.poolBudgetDialog.memory', 'Memory (GiB)')}
          value={memory}
          onChange={setMemory}
        />
        <FleetNumberField
          label={t('fleet.poolBudgetDialog.pods', 'Pods')}
          value={pods}
          onChange={setPods}
        />
      </div>
    </FleetDialogFrame>
  )
}

/** A project's cap on workers at once, over every host and pool. */
export function FleetProjectLimitDialog({
  project,
  actions
}: {
  project: FleetProjectLimit
  actions: FleetActions
}): React.JSX.Element {
  const t = useTranslate()
  const [max, setMax] = useState(text(project.maxWorkers))
  const [busy, setBusy] = useState(false)
  const value = readLimit(max)
  return (
    <FleetDialogFrame
      title={t('fleet.projectDialog.title', 'Workers at once for {{name}}', {
        name: projectName(project.projectKey)
      })}
      description={t('fleet.projectDialog.running', '{{n}} running now.', { n: project.running })}
      confirmLabel={t('fleet.dialog.save', 'Save')}
      busy={busy}
      disabled={value === undefined}
      onClose={actions.closeDialog}
      onConfirm={() => {
        setBusy(true)
        void actions
          .run('orchestration.projectLimitSet', {
            repo: project.projectKey,
            maxWorkers: value === null || value === undefined ? null : Math.round(value)
          })
          .then(() => actions.closeDialog())
      }}
    >
      <FleetNumberField
        label={t('fleet.projectDialog.max', 'Workers at once')}
        value={max}
        onChange={setMax}
        hint={t('fleet.dialog.emptyRemoves', 'Empty: remove the limit')}
      />
    </FleetDialogFrame>
  )
}

/** The last part of a project's key (a path or remote): enough to recognise it, nothing more. */
export function projectName(key: string): string {
  return (
    key
      .replace(/\.git$/, '')
      .split(/[/:]/)
      .findLast((part) => part !== '') ?? key
  )
}

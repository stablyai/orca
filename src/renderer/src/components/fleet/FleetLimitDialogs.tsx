import { useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { formatMib } from '../../../../shared/orchestration/hosts/host-resources-contract'
import type {
  FleetHost,
  FleetPool,
  FleetProjectLimit
} from '../../../../shared/orchestration/fleet-dashboard/fleet-dashboard-contract'
import { FleetDialogFrame, FleetNumberField, readLimit } from './FleetDialogFrame'
import { FleetWorkerLimitField, readWorkerLimit } from './FleetWorkerLimitField'
import { MAX_MEMBER_WORKERS } from '../../../../shared/orchestration/hosts/host-registry-contract'

import type { FleetActions } from './use-fleet-actions'

const MIB_PER_GIB = 1024
/** The highest per-host limit orchestration.hostSet takes. */
const MAX_HOST_WORKERS = 1000

function gib(mib: number | null | undefined): string {
  return mib === null || mib === undefined ? '' : String(Math.round((mib / MIB_PER_GIB) * 10) / 10)
}

function text(value: number | null | undefined): string {
  return value === null || value === undefined ? '' : String(value)
}

/** The owner's worker budget on one host: RAM and CPU for this coordinator's work, and an
 *  opt-in limit on workers at once. */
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
  const [limited, setLimited] = useState(host.maxWorkers !== null)
  const [max, setMax] = useState(text(host.maxWorkers))
  const [busy, setBusy] = useState(false)
  const values = {
    workerRamMib: readLimit(ram, MIB_PER_GIB),
    workerCpu: readLimit(cpu),
    // 0 stays valid for a host: it takes no work.
    maxWorkers: readWorkerLimit(limited, max, MAX_HOST_WORKERS, 0)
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
      title={t('fleet.budgetDialog.settingsTitle', 'Worker settings on {{name}}', {
        name: host.name
      })}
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
            maxWorkers: values.maxWorkers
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
        <FleetWorkerLimitField
          limited={limited}
          onLimitedChange={(next) => {
            setLimited(next)
            if (next && max.trim() === '') {
              setMax(String(Math.max(1, host.load)))
            }
          }}
          value={max}
          onChange={setMax}
          invalid={values.maxWorkers === undefined}
          numberLabel={t('fleet.budgetDialog.max', 'Workers at once')}
        />
      </div>
    </FleetDialogFrame>
  )
}

/** A pool's budget (what its running members may ask for together) and its opt-in limit on
 *  workers per member; both apply to running members. */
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
  const [limited, setLimited] = useState(pool.pool.memberMaxWorkers !== null)
  const [perMember, setPerMember] = useState(text(pool.pool.memberMaxWorkers))
  const [busy, setBusy] = useState(false)
  const values = {
    cpu: readLimit(cpu),
    memoryMib: readLimit(memory, MIB_PER_GIB),
    maxPods: readLimit(pods)
  }
  const memberMaxWorkers = readWorkerLimit(limited, perMember, MAX_MEMBER_WORKERS)
  // A pool grows only within a budget or its quota: one it had is never saved empty.
  const hasBudget =
    Object.values(values).some((v) => v !== null && v !== 0) || !!budget?.ephemeralMib
  const valid =
    Object.values(values).every((v) => v !== undefined) &&
    memberMaxWorkers !== undefined &&
    (hasBudget || !budget)
  return (
    <FleetDialogFrame
      title={t('fleet.poolBudgetDialog.settingsTitle', 'Settings for pool {{name}}', {
        name: pool.pool.name
      })}
      description={t(
        'fleet.poolBudgetDialog.settingsDescription',
        'The budget caps what running members ask for together; the tighter of it and the namespace quota applies. Changes apply to running members.'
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
            memberMaxWorkers,
            ...(hasBudget
              ? {
                  budget: {
                    cpu: positive(values.cpu),
                    memoryMib: values.memoryMib ? Math.round(values.memoryMib) : null,
                    ephemeralMib: budget?.ephemeralMib ?? null,
                    maxPods: values.maxPods ? Math.round(values.maxPods) : null
                  }
                }
              : {})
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
        <FleetWorkerLimitField
          limited={limited}
          onLimitedChange={(next) => {
            setLimited(next)
            if (next && perMember.trim() === '') {
              setPerMember('1')
            }
          }}
          value={perMember}
          onChange={setPerMember}
          invalid={memberMaxWorkers === undefined}
          numberLabel={t('fleet.poolBudgetDialog.perMember', 'Workers per member')}
          hint={t(
            'fleet.poolBudgetDialog.limitHint',
            'Off: no limit. Each member takes work while its RAM, CPU and disk have room for it.'
          )}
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

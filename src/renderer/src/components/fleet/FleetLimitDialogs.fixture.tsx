import { defineFixture } from '../../component-fixtures/component-fixture'
import { fixtureFleetHost } from './fleet-fixture-hosts'
import { SAMPLE_POOL } from './fleet-sample-fixture-data'
import { FleetBudgetDialog, FleetPoolBudgetDialog } from './FleetLimitDialogs'
import type { FleetActions } from './use-fleet-actions'

const noop = (): void => {}

const actions: FleetActions = {
  dialog: null,
  closeDialog: noop,
  run: async () => true,
  setAway: noop,
  undrain: noop,
  openWorker: noop,
  askDrain: noop,
  askBudget: noop,
  askTrust: noop,
  setTrust: async () => ({ kind: 'set' }),
  askMove: noop,
  move: async () => true,
  cancelMove: noop,
  continueOn: noop,
  listTransfers: async () => [],
  askSuspendIdle: noop,
  askPoolBudget: noop,
  askProjectLimit: noop,
  askUseAsWorker: noop,
  askStopWorker: noop,
  askRemoveHost: noop,
  removeHost: async () => ({ ok: true })
}

// No limit: the default, where room alone decides.
export const hostUnlimited = defineFixture({
  width: 520,
  render: () => (
    <FleetBudgetDialog
      host={fixtureFleetHost('env-build-box-1', 'build-box-1', 2, { maxWorkers: null })}
      actions={actions}
    />
  )
})

export const hostLimited = defineFixture({
  width: 520,
  render: () => (
    <FleetBudgetDialog
      host={fixtureFleetHost('env-build-box-2', 'build-box-2', 1, { maxWorkers: 3 })}
      actions={actions}
    />
  )
})

const budget = { cpu: 16, memoryMib: 32_768, ephemeralMib: null, maxPods: 4 }

export const poolUnlimited = defineFixture({
  width: 520,
  render: () => (
    <FleetPoolBudgetDialog
      pool={{ ...SAMPLE_POOL, pool: { ...SAMPLE_POOL.pool, memberMaxWorkers: null, budget } }}
      actions={actions}
    />
  )
})

export const poolLimited = defineFixture({
  width: 520,
  render: () => (
    <FleetPoolBudgetDialog
      pool={{ ...SAMPLE_POOL, pool: { ...SAMPLE_POOL.pool, memberMaxWorkers: 2, budget } }}
      actions={actions}
    />
  )
})

import { defineFixture } from '../../component-fixtures/component-fixture'
import { fixtureFleetHost } from './fleet-fixture-hosts'
import { FleetHostRemoveDialog } from './FleetHostRemoveDialog'
import type { FleetActions, FleetHostRemoveOutcome } from './use-fleet-actions'

const noop = (): void => {}

function fixtureActions(outcome: FleetHostRemoveOutcome): FleetActions {
  return {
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
    removeHost: async () => outcome
  }
}

const awayPod = fixtureFleetHost('env-pod-7', 'gpu-pool-7', 0, { leaseState: 'away' })

export const idle = defineFixture({
  width: 520,
  render: () => <FleetHostRemoveDialog host={awayPod} actions={fixtureActions({ ok: true })} />
})

export const busy = defineFixture({
  width: 520,
  render: () => (
    <FleetHostRemoveDialog
      host={fixtureFleetHost('env-pod-3', 'gpu-pool-3', 2, { leaseState: 'lost' })}
      actions={fixtureActions({ ok: true })}
    />
  )
})

// The coordinator saw workers the snapshot did not: its refusal shows, and the force label replaces Remove.
export const refusedBusy = defineFixture({
  width: 520,
  render: () => (
    <FleetHostRemoveDialog
      host={awayPod}
      actions={fixtureActions({
        ok: false,
        code: 'host_busy',
        reason: 'gpu-pool-7 still runs 1 worker; remove it with force to stop it.'
      })}
    />
  ),
  interact: async (frame) => {
    const confirm = [
      ...frame.ownerDocument.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')
    ].find((button) => button.textContent === 'Remove host')
    confirm?.click()
    for (let i = 0; i < 40 && !frame.ownerDocument.querySelector('[role="alert"]'); i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
  }
})

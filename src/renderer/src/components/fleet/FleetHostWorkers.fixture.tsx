import { defineFixture } from '../../component-fixtures/component-fixture'
import { FleetHostWorkers } from './FleetHostWorkers'
import type { FleetActions } from './use-fleet-actions'
import { FIXTURE_AT, fixtureFleetHost } from './fleet-fixture-hosts'

const noop = (): undefined => undefined
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every FleetActions member is a function; the fixture never calls them.
const actions = new Proxy({}, { get: () => noop }) as FleetActions

const worker = { taskId: null, agent: 'claude', status: 'ready', startedAt: FIXTURE_AT }

// A titled Task, and one whose Task this Orca has no record of: it reads "Worker", never its Dispatch ID.
export const placedWorkers = defineFixture({
  width: 520,
  render: () => (
    <FleetHostWorkers
      host={fixtureFleetHost('w1', 'build-vm-1', 2, {
        workers: [
          { ...worker, dispatchId: 'ctx_fixture_a', title: 'Tidy the release notes' },
          { ...worker, dispatchId: 'ctx_fixture_b', title: null }
        ]
      })}
      actions={actions}
      nowMs={Date.parse(FIXTURE_AT) + 12 * 60_000}
      expansionKey="fixture:w1"
    />
  )
})

const accounts = { agent: 'claude' as const, followsSelected: true, offSelected: false }

// After a switch to "Team B": one worker followed it, a pinned one stays on the old account, and one
// stopped at its limit offers to continue on the account that has room.
export const workerAccounts = defineFixture({
  width: 720,
  render: () => (
    <FleetHostWorkers
      host={fixtureFleetHost('w2', 'build-vm-2', 3, {
        workers: [
          {
            ...worker,
            dispatchId: 'ctx_fixture_c',
            title: 'Port the importer',
            account: { ...accounts, accountId: 'b', name: 'Team B', ordinal: 2 }
          },
          {
            ...worker,
            dispatchId: 'ctx_fixture_d',
            title: 'Fix the flaky upload test',
            account: {
              ...accounts,
              accountId: 'a',
              name: null,
              ordinal: 1,
              followsSelected: false,
              offSelected: true
            }
          },
          {
            ...worker,
            dispatchId: 'ctx_fixture_e',
            title: 'Draft the migration guide',
            account: {
              ...accounts,
              accountId: 'a',
              name: null,
              ordinal: 1,
              followsSelected: false,
              offSelected: true,
              limitedUntil: null,
              continueOn: { accountId: 'b', name: 'Team B', ordinal: 2 }
            }
          }
        ]
      })}
      actions={actions}
      nowMs={Date.parse(FIXTURE_AT) + 40 * 60_000}
      expansionKey="fixture:w2"
    />
  )
})

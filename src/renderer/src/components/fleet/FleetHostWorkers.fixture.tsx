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

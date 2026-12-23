import type { QuiboOrgSnapshot } from '../../../../shared/quibo/control-room-types'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { seedWorkingAgent } from './quibo-pipeline-agent.test-fixture'
import {
  allMachines,
  builder,
  offlineSnapshot,
  overview,
  PipelineSample,
  seeded,
  seededWithFacts,
  seedReview,
  snapshotWith,
  studio,
  tickets
} from './quibo-pipeline.test-fixture'

/** T-101 and T-102 local, with T-102 and T-105 waiting for a person, T-103 and T-106 cloud, the rest with no known agent. */
export const rows = defineFixture({
  width: 1240,
  setup: seedReview,
  render: () => <PipelineSample snapshot={seeded} />
})
/** The same engine once it records pull request facts, with a finished ticket in place of T-107. */
export const rowsWithFacts = defineFixture({
  width: 1240,
  setup: () => {
    seedReview()
    seedWorkingAgent()
  },
  render: () => <PipelineSample snapshot={seededWithFacts} />
})
/** More stuck tickets than the banner lists, one without a reason. */
export const manyStuck = defineFixture({
  width: 760,
  setup: seedReview,
  render: () => (
    <PipelineSample
      snapshot={snapshotWith({
        tickets: tickets.map((entry) => ({ ...entry, status: 'needs-owner' }))
      })}
    />
  )
})
export const empty = defineFixture({
  width: 1240,
  render: () => <PipelineSample snapshot={snapshotWith({})} />
})
export const engineOffline = defineFixture({
  width: 1240,
  render: () => <PipelineSample snapshot={offlineSnapshot} />
})
export const loading = defineFixture({
  width: 1240,
  render: () => <PipelineSample snapshot={null} />,
  interact: async (frame) => {
    while (!frame.textContent?.includes('Loading tickets')) {
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
  }
})
export const severalComputers = defineFixture({
  width: 1240,
  setup: seedReview,
  render: () => (
    <PipelineSample
      computer={allMachines}
      snapshot={seeded}
      fleet={[overview(studio, seeded), overview(builder, offlineSnapshot)]}
    />
  )
})

async function openRuns(frame: HTMLElement): Promise<void> {
  const tab = [...frame.querySelectorAll('[role="tab"]')].find(
    ({ textContent }) => textContent === 'Runs'
  )
  tab?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
  await new Promise((resolve) => setTimeout(resolve, 300))
}
const runsOf = (snapshot: QuiboOrgSnapshot, width = 1240) =>
  defineFixture({
    width,
    setup: seedReview,
    interact: openRuns,
    render: () => <PipelineSample snapshot={snapshot} />
  })

/** Only the tickets with a claim; T-105's engine did not say when it was taken. */
export const runs = runsOf(seededWithFacts)
export const runsNarrow = runsOf(seededWithFacts, 760)
export const runsEmpty = runsOf(snapshotWith({ tickets }))
export const runsUnread = runsOf(snapshotWith({ tickets, unread: ['claims'] }))
export const runsOlderComputer = runsOf({ ...seeded, unread: undefined })
export const ticketsUnread = defineFixture({
  width: 1240,
  render: () => <PipelineSample snapshot={snapshotWith({ unread: ['tickets'] })} />
})

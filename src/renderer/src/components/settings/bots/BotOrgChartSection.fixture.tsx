import { defineFixture } from '../../../component-fixtures/component-fixture'
import { fixtureBot } from '../../../component-fixtures/fixture-bots'
import { BotOrgChart } from './BotOrgChartSection'

const chief = fixtureBot('chief', 'Chief', 'H1', { agent: 'codex' })
const lead = fixtureBot('lead', 'PR review lead', 'K2', { agent: 'codex', reportsTo: 'chief' })
const TEAM = [
  chief,
  lead,
  fixtureBot('review-claude', 'Reviewer (Claude)', 'D1', { reportsTo: 'chief' }),
  fixtureBot('review-codex', 'Reviewer (Codex)', 'F1', { agent: 'codex', reportsTo: 'chief' }),
  fixtureBot('release', 'Release manager', 'M1', { paused: true }),
  fixtureBot('docs', 'Docs bot', 'B1')
]

function Frame({ children }: { children: React.ReactNode }): React.JSX.Element {
  return <div className="settings-view-shell space-y-6 bg-background px-8 py-6">{children}</div>
}

export const oneComputer = defineFixture({
  width: 720,
  render: () => (
    <Frame>
      <BotOrgChart hosts={[{ hostId: 'local', name: 'This Mac', bots: TEAM }]} />
    </Frame>
  )
})

export const twoComputers = defineFixture({
  width: 720,
  render: () => (
    <Frame>
      <BotOrgChart
        hosts={[
          { hostId: 'local', name: 'This Mac', bots: TEAM },
          {
            hostId: 'runtime:studio',
            name: 'Studio',
            bots: [
              fixtureBot('patrol', 'Patrol', 'G1'),
              fixtureBot('infra', 'Infra', 'E1', { agent: 'codex', reportsTo: 'patrol' })
            ]
          }
        ]}
      />
    </Frame>
  )
})

// Records no write would save: a line two levels deep, a loop, and a manager that is gone.
export const olderRecords = defineFixture({
  width: 720,
  render: () => (
    <Frame>
      <BotOrgChart
        hosts={[
          {
            hostId: 'local',
            name: 'This Mac',
            bots: [
              chief,
              lead,
              fixtureBot('review-claude', 'Reviewer (Claude)', 'D1', { reportsTo: 'lead' }),
              fixtureBot('loop-a', 'Loop A', 'F1', { reportsTo: 'loop-b' }),
              fixtureBot('loop-b', 'Loop B', 'M1', { reportsTo: 'loop-a' }),
              fixtureBot('orphan', 'Orphan', 'B1', { reportsTo: 'deleted-bot' })
            ]
          }
        ]}
      />
    </Frame>
  )
})

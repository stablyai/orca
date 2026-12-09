import { defineFixture } from '../../../component-fixtures/component-fixture'
import { stubBots } from '../../../component-fixtures/fixture-bots'
import { BotA2aGroup } from './BotA2aGroup'

const bot = { id: 'fixture-review-bot', hostId: 'local' as const, agent: 'claude' }
export const unpublished = defineFixture({
  width: 520,
  setup: () =>
    stubBots([], undefined, {
      results: { 'bots.a2a.status': { discoveryUrl: null, clients: [] } }
    }),
  render: () => (
    <div className="bg-background p-6">
      <BotA2aGroup bot={bot} />
    </div>
  )
})
export const published = defineFixture({
  width: 520,
  setup: () =>
    stubBots([], undefined, {
      results: {
        'bots.a2a.status': {
          discoveryUrl:
            'https://agent.example.com/a2a/fixture-review-bot/.well-known/agent-card.json',
          clients: [{ id: 'fixture-client', name: 'Team assistant' }]
        }
      }
    }),
  render: () => (
    <div className="bg-background p-6">
      <BotA2aGroup bot={bot} />
    </div>
  )
})

export const unsupported = defineFixture({
  width: 520,
  setup: () =>
    stubBots([], undefined, {
      results: { 'bots.a2a.status': { discoveryUrl: null, clients: [] } }
    }),
  render: () => (
    <div className="bg-background p-6">
      <BotA2aGroup bot={{ ...bot, agent: 'codex' }} />
    </div>
  )
})

export const unavailable = defineFixture({
  width: 520,
  setup: () => stubBots([]),
  render: () => (
    <div className="bg-background p-6">
      <BotA2aGroup bot={bot} />
    </div>
  )
})

import { defineFixture } from '../../component-fixtures/component-fixture'
import type { BotRequestCard } from '../../../../shared/bots/bot-request-card'
import { NativeChatBotRequestCard } from './NativeChatBotRequestCard'
import { FIXTURE_AT, installFixtureTeammates } from './native-chat-timeline-fixture-data'

const HERE = 'installation-here'
const client = { installationId: HERE, computer: 'Studio Mac' }

// Two asks from a paired server's chat to an agent here, both held behind the server's one prompt.
const first: BotRequestCard = {
  toBotId: 'agent-design',
  toBotName: 'Design',
  purpose: 'question',
  subject: 'Tone for the empty state',
  messageId: 'mail-first',
  client
}
const second: BotRequestCard = {
  toBotId: 'agent-design',
  toBotName: 'Design',
  purpose: 'handoff',
  subject: 'Draft the release notes',
  messageId: 'mail-second',
  client
}

function setup(): void {
  installFixtureTeammates([], {
    'status.get': () => ({ hostDescriptor: { installationId: HERE } }),
    'pairedServerAsks.servers': () => ({ servers: [] }),
    'pairedServerAsks.list': () => ({
      cards: [
        {
          kind: 'server_access',
          messageId: 'mail-first',
          waitingMessageIds: ['mail-first', 'mail-second'],
          environmentId: 'env-dev-linux',
          serverName: 'dev-linux',
          botId: 'agent-design',
          rootSession: '',
          from: { label: 'dev-linux', sender: null },
          subject: '',
          body: '',
          createdAt: '2026-11-30T00:00:00Z'
        }
      ]
    })
  })
}

export const heldBehindOnePrompt = defineFixture({
  width: 600,
  setup,
  render: () => (
    <div className="flex flex-col gap-1 bg-chat-pane p-4">
      {[first, second].map((card, index) => (
        <NativeChatBotRequestCard
          key={card.messageId}
          card={card}
          cardId={`held-${index}`}
          timestamp={FIXTURE_AT + index * 60_000}
          fallback={card.subject}
        />
      ))}
    </div>
  )
})

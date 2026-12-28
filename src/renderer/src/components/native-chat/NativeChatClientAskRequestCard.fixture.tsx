import { defineFixture } from '../../component-fixtures/component-fixture'
import type { BotRequestCard } from '../../../../shared/bots/requests/bot-request-card'
import { NativeChatBotRequestCard } from './NativeChatBotRequestCard'
import { NativeChatVisualOwnerContext } from '@/lib/agent-session/tab-identity/native-chat-visual-owner'
import {
  FIXTURE_AT,
  fixtureParam,
  installFixtureTeammates
} from './native-chat-timeline-fixture-data'

const HERE = 'installation-here'
const client = { installationId: HERE, computer: 'Studio Mac' }

const VISUAL_OWNER = {
  target: { kind: 'local' } as const,
  sessionId: 'session-builder',
  worktreeId: 'wt-builder'
}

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

const delivered: BotRequestCard = {
  toBotId: 'agent-design',
  toBotName: 'Design',
  purpose: 'question',
  subject: 'Empty state',
  messageId: 'mail-delivered',
  client
}
const declined: BotRequestCard = {
  toBotId: 'agent-design',
  toBotName: 'Design',
  purpose: 'question',
  subject: 'Empty state',
  messageId: 'mail-declined',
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
    }),
    'bots.request.outcome': (params) => {
      if (fixtureParam(params, 'messageId') === 'mail-declined') {
        return { outcome: 'dropped', answer: 'Declined on Studio Mac.', mailIds: [] }
      }
      if (fixtureParam(params, 'messageId') === 'mail-delivered') {
        return { outcome: null, answer: null, mailIds: [], delivered: true }
      }
      return { outcome: null, answer: null, mailIds: [] }
    }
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

// After Allow once ("· Delivered") and after Not now ("· Declined", with details expandable).
export const afterAllowOnceAndNotNow = defineFixture({
  width: 600,
  setup,
  render: () => (
    <NativeChatVisualOwnerContext.Provider value={VISUAL_OWNER}>
      <div className="native-chat-appearance flex flex-col gap-2 bg-chat-pane p-4">
        <NativeChatBotRequestCard
          card={delivered}
          cardId="delivered-0"
          timestamp={FIXTURE_AT}
          fallback={delivered.subject}
        />
        <NativeChatBotRequestCard
          card={declined}
          cardId="declined-1"
          timestamp={FIXTURE_AT + 60_000}
          fallback={declined.subject}
        />
      </div>
    </NativeChatVisualOwnerContext.Provider>
  )
})

import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { stubBots } from '../../../../component-fixtures/fixture-bots'
import { NativeChatMessageList } from '../../NativeChatMessageList'
import type { NativeChatLiveSession } from '../../session/terminal/read/native-chat-live-session-contract'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import type {
  BotRequestCard,
  BotRequestCardReading
} from '../../../../../../shared/bots/bot-request-card'
import { mascotAvatar, type BotMascotId } from '../../../../../../shared/bot-avatar'
import type { Bot } from '../../../../../../shared/bot-types'

const STARTED_AT = 1_800_000_000_000
let sent = 0
function at(): number {
  sent += 1
  return STARTED_AT + sent * 60_000
}

function bot(id: string, name: string, mascot: BotMascotId): Bot {
  return {
    id,
    name,
    hostId: 'local',
    folder: id,
    folderWorkspaceId: `fw-${id}`,
    agent: 'claude',
    avatar: mascotAvatar(mascot),
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: `chat-${id}`,
    createdAt: 1,
    updatedAt: 1
  }
}

const forge = bot('forge', 'Forge', 'F1')
const pulse = bot('pulse', 'Pulse', 'M1')
const scout = bot('scout', 'Scout', 'B1')

function text(id: string, role: NativeChatMessage['role'], body: string): NativeChatMessage {
  return { id, role, source: 'transcript', timestamp: at(), blocks: [{ type: 'text', text: body }] }
}

function request(id: string, to: Bot, purpose: BotRequestCard['purpose'], subject: string) {
  const card: BotRequestCard = {
    toBotId: to.id,
    toBotName: to.name,
    purpose,
    subject,
    messageId: `mail-${id}`
  }
  const line = `${purpose === 'question' ? 'Asked' : 'Handed to'} ${to.name}: ${subject}`
  return {
    id,
    role: 'system',
    source: 'transcript',
    timestamp: at(),
    blocks: [{ type: 'text', text: line, presentation: 'bot-request', botRequest: card }]
  } satisfies NativeChatMessage
}

const messages: NativeChatMessage[] = [
  text(
    'ask',
    'user',
    "Plan Friday's launch with the team: the banner, the post and a market check."
  ),
  text('split', 'assistant', 'Splitting it across the team.'),
  request('banner', forge, 'handoff', 'Draw the launch banner'),
  request('post', pulse, 'handoff', 'Write the launch post and the socials'),
  request('market', scout, 'question', 'Does anyone else launch on Friday?'),
  text(
    'waiting',
    'assistant',
    "Forge, Pulse and Scout are on it. I'll put it together when they report."
  )
]

const READINGS: Record<string, BotRequestCardReading> = {
  'mail-banner': {
    outcome: 'answered',
    answer: 'The banner is ready: 1600×900 and 1080×1080, in the launch folder.',
    mailIds: ['reply-banner'],
    chatId: 'forge-launch'
  },
  'mail-post': { outcome: null, answer: null, mailIds: [], chatId: 'pulse-launch' },
  'mail-market': {
    outcome: 'answered',
    answer: 'Nobody else launches on Friday. Keep the 10:00 slot.',
    mailIds: ['reply-market'],
    chatId: 'scout-launch'
  }
}

function messageIdOf(params: unknown): string {
  return typeof params === 'object' &&
    params !== null &&
    'messageId' in params &&
    typeof params.messageId === 'string'
    ? params.messageId
    : ''
}

function setup(): void {
  stubBots([forge, pulse, scout])
  const base = window.api.runtime
  Reflect.set(window.api, 'runtime', {
    ...base,
    call: async (request: Parameters<typeof base.call>[0]) =>
      request.method === 'bots.request.outcome'
        ? { ok: true, result: READINGS[messageIdOf(request.params)] }
        : base.call(request)
  })
}

function sessionOf(rows: NativeChatMessage[]): NativeChatLiveSession {
  return {
    messages: rows,
    agent: 'claude',
    sessionId: 'fixture',
    status: 'ready',
    readPhase: 'ready',
    hasMore: false,
    loadingEarlier: false,
    olderHistoryGeneration: 0,
    loadEarlier: async () => 'applied'
  }
}

function render(): React.JSX.Element {
  return (
    <div className="flex h-[420px] flex-col">
      <NativeChatMessageList session={sessionOf(messages)} isWorking={false} expandSignal={false} />
    </div>
  )
}

export const closed = defineFixture({ width: 640, setup, render })

async function openTracker(frame: HTMLElement): Promise<void> {
  for (let tries = 0; tries < 40; tries += 1) {
    const toggle = frame
      .querySelector('[data-native-chat-bot-handoff-marks]')
      ?.closest('.group\\/event-row')
      ?.querySelector<HTMLButtonElement>('button[aria-expanded]')
    if (toggle) {
      toggle.click()
      await new Promise((resolve) => setTimeout(resolve, 300))
      return
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

export const opened = defineFixture({ width: 640, setup, render, interact: openTracker })

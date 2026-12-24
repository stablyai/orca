import { useRef, useState } from 'react'
import type { BotGroupMessage, BotGroupTurn } from '../../../../shared/bots/bot-group'
import { mascotAvatar } from '../../../../shared/bot-avatar'
import { foldBotGroupPeerExchanges } from '../../../../shared/bots/bot-group-peer-exchange'
import type { NativeChatMessage } from '../../../../shared/native-chat/native-chat-types'
import { createProgrammaticScrollMarks } from '@/lib/list-interaction/virtualized-scrolling/programmatic-scroll-marks'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { NativeChatTranscriptColumn } from '../native-chat/NativeChatTranscriptColumn'
import { BotGroupMessageList } from './BotGroupMessageList'
import { BotGroupTranscriptRows } from './bot-group-transcript-rows'

// One question to Lead, who asks Researcher, Builder and Reviewer before answering.
const BOTS = {
  lead: { name: 'Lead', avatar: mascotAvatar('F1') },
  researcher: { name: 'Researcher', avatar: mascotAvatar('N1') },
  builder: { name: 'Builder', avatar: mascotAvatar('L2') },
  reviewer: { name: 'Reviewer', avatar: mascotAvatar('K2') }
}
type BotId = keyof typeof BOTS
type Saved = Partial<BotGroupTurn>

const bot = (id: BotId) => ({ id, name: BOTS[id].name })

function turn(id: BotId, operationId: string, saved: Saved): BotGroupTurn {
  return {
    operationId,
    botId: id,
    botName: BOTS[id].name,
    avatar: BOTS[id].avatar,
    agent: 'claude',
    sessionId: `bot-group-member-${id}`,
    ...saved
  }
}

function mail(
  sequence: number,
  to: BotId,
  line: Pick<BotGroupMessage, 'requester' | 'answeredBy' | 'answeredLines'>,
  saved: Saved
): BotGroupMessage {
  return {
    id: `mail-${sequence}`,
    groupId: 'group',
    sequence,
    author: { kind: 'bot', ...bot(to) },
    text: '',
    createdAt: sequence,
    rootRequestId: 'post',
    ...line,
    turns: [turn(to, `op-${sequence}`, { mailbox: true, ...saved })]
  }
}

const asked = (sequence: number, to: BotId, answer: string, durationMs: number) =>
  mail(
    sequence,
    to,
    { requester: bot('lead') },
    { reply: null, answer, outcome: 'success', durationMs }
  )
const read = (sequence: number, peer: BotId, asked: number) =>
  mail(
    sequence,
    'lead',
    { answeredBy: bot(peer), answeredLines: [`mail-${asked}`] },
    { reply: null, openerKeepsTurn: true, keptBy: 'op-lead' }
  )

const ROOM: BotGroupMessage[] = [
  {
    id: 'post',
    groupId: 'group',
    sequence: 1,
    author: { kind: 'owner' },
    text: '@Lead Should we move the nightly export to the new queue this week? Check with the others first.',
    createdAt: 1,
    turns: [
      turn('lead', 'op-lead', {
        reply:
          '**Yes, but on Thursday, behind the existing flag.**\n\n1. Builder can switch the producer in about a day; the consumer already reads both formats.\n2. Reviewer wants retries capped before launch, so that lands first.\n3. Roll back by turning the flag off. No data migration is involved.',
        outcome: 'success',
        durationMs: 180_000
      })
    ]
  },
  asked(
    2,
    'researcher',
    'The new queue held 4x our peak in the last load test. The old one drops jobs above 2x, which we hit twice this month.',
    34_000
  ),
  asked(
    3,
    'builder',
    'About one day: the producer change is small and the consumer already accepts both formats. I would ship it behind the existing flag.',
    19_000
  ),
  asked(
    4,
    'reviewer',
    'Cap retries first. Without a limit, one bad export could retry all night.',
    7_000
  ),
  read(5, 'reviewer', 4),
  read(6, 'researcher', 2),
  read(7, 'builder', 3)
]

const noop = () => {}

function Room({ folded }: { folded: boolean }): React.JSX.Element {
  const scrollRef = useRef<HTMLDivElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const [marks] = useState(createProgrammaticScrollMarks)
  const [roomRows] = useState(() => new BotGroupTranscriptRows())
  const ownerRows = new Map<string, NativeChatMessage>([
    [
      'post',
      {
        id: 'post',
        role: 'user',
        blocks: [{ type: 'text', text: ROOM[0]!.text }],
        timestamp: 1,
        source: 'transcript'
      }
    ]
  ])
  return (
    <div data-native-chat-root ref={rootRef}>
      <div ref={scrollRef} className="scrollbar-sleek h-[960px] overflow-y-auto p-4">
        <NativeChatTranscriptColumn className="py-2">
          <BotGroupMessageList
            messages={folded ? foldBotGroupPeerExchanges(ROOM) : ROOM}
            hostId="local"
            groupId="group"
            threadId={undefined}
            tabId="room-tab"
            isVisible
            findActive={false}
            scrollRef={scrollRef}
            programmaticScrollMarks={marks}
            readerAtEnd={() => true}
            leaveEnd={noop}
            ownerRows={ownerRows}
            roomContext={null}
            fileContexts={new Map()}
            roomLinks={{ onLinkClick: undefined, request: noop, rootRef }}
            roomRows={roomRows}
            sessions={new Map()}
            onStop={noop}
            onReply={noop}
            scrollMessageToTop={noop}
            unaskedOwnerIds={new Set()}
          />
        </NativeChatTranscriptColumn>
      </div>
    </div>
  )
}

/** 1 · Every line on the timeline: the answer sits above six rows of bots talking to each other. */
export const unfolded = defineFixture({ width: 720, render: () => <Room folded={false} /> })

/** 2 · The same room folded: the question, one quiet row, the answer. */
export const folded = defineFixture({ width: 720, render: () => <Room folded /> })

/** 3 · Opened: the same lines and replies, in the order they came. */
export const opened = defineFixture({
  width: 720,
  render: () => <Room folded />,
  interact: (frame) =>
    frame.querySelector<HTMLButtonElement>('[data-group-exchange] button')?.click()
})

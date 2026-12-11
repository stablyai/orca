import { mascotAvatar } from '../../../../shared/bot-avatar'
import {
  botGroupOwnerMessageBlocks,
  buildBotGroupThreadForest,
  DEFAULT_BOT_GROUP_MAX_VISUAL_DEPTH,
  type BotGroupMessage,
  type BotGroupTurn
} from '../../../../shared/bots/bot-group'
import type { BotGroupPostedReply } from '../../../../shared/bots/bot-group-schema'
import type { NativeChatMessage } from '../../../../shared/native-chat/native-chat-types'

const GROUP_ID = 'group-release-eng'
const BASE_TIME = Date.UTC(2026, 11, 11, 14, 20, 0)

export const FIXTURE_BOTS = {
  release: {
    botId: 'bot-release',
    botName: 'Release Bot',
    avatar: mascotAvatar('F1'),
    agent: 'claude' as const,
    sessionId: 'bot-group-member-release'
  },
  reviewer: {
    botId: 'bot-reviewer',
    botName: 'Code Reviewer',
    avatar: mascotAvatar('B1'),
    agent: 'codex' as const,
    sessionId: 'bot-group-member-reviewer'
  },
  tests: {
    botId: 'bot-tests',
    botName: 'Test Runner',
    avatar: mascotAvatar('G1'),
    agent: 'codex' as const,
    sessionId: 'bot-group-member-tests'
  }
}

type FixtureBot = (typeof FIXTURE_BOTS)[keyof typeof FIXTURE_BOTS]

const turn = (
  bot: FixtureBot,
  operationId: string,
  reply: string,
  durationMs = 3600
): BotGroupTurn => ({
  ...bot,
  operationId,
  reply,
  outcome: 'success',
  durationMs
})

const ownerMsg = (
  id: string,
  sequence: number,
  minuteOffset: number,
  text: string,
  extra: Partial<BotGroupMessage> = {}
): BotGroupMessage => ({
  id,
  sequence,
  groupId: GROUP_ID,
  createdAt: BASE_TIME + minuteOffset * 60_000,
  text,
  author: { kind: 'owner' },
  turns: [],
  ...extra
})

function buildScenario(messages: BotGroupMessage[], replies: BotGroupPostedReply[] = []) {
  const ownerRows: ReadonlyMap<string, NativeChatMessage> = new Map(
    messages
      .filter((message) => message.author.kind === 'owner')
      .map((message) => [
        message.id,
        {
          id: message.id,
          role: 'user',
          blocks: botGroupOwnerMessageBlocks(message),
          timestamp: message.createdAt,
          source: 'transcript'
        } satisfies NativeChatMessage
      ])
  )
  return {
    messages,
    replies,
    forest: buildBotGroupThreadForest(messages, replies, {
      maxVisualDepth: DEFAULT_BOT_GROUP_MAX_VISUAL_DEPTH
    }),
    ownerRows
  }
}

/** Scenario 1: Shared owner post answered by two bots, with an owner follow-up nested under the 2nd bot answer. */
export function buildSecondBotTurnScenario({
  includeSecondTopic = true
}: { includeSecondTopic?: boolean } = {}) {
  const { release, reviewer, tests } = FIXTURE_BOTS
  const messages: BotGroupMessage[] = [
    ownerMsg(
      'msg-release',
      1,
      0,
      '@Release Bot @Code Reviewer Can we cut the v2.4 release candidate today, or is the SQLite migration still blocking?',
      {
        turns: [
          turn(
            release,
            'op-release-1',
            'CI is green on `main` and the signed desktop builds are staged. Ready to tag as soon as the migration review clears.',
            3100
          ),
          turn(
            reviewer,
            'op-reviewer-1',
            'One blocker left: the index backfill holds a write lock for ~400ms on large workspaces. Switching to a chunked transaction fixes it.',
            5400
          )
        ]
      }
    ),
    ownerMsg(
      'msg-followup-second-bot',
      2,
      2,
      "@Code Reviewer Let's ship the chunked backfill first — can you confirm the rollback path is safe?",
      {
        displayPlacement: {
          kind: 'attach',
          messageId: 'msg-release',
          operationId: 'op-reviewer-1'
        },
        turns: [
          turn(
            reviewer,
            'op-reviewer-2',
            'Confirmed. Each chunk commits idempotently in batches of 500 rows, so an interrupted migration resumes cleanly on restart.',
            2800
          )
        ]
      }
    ),
    ...(includeSecondTopic
      ? [
          ownerMsg(
            'msg-telemetry',
            3,
            5,
            '@Test Runner Did the nightly macOS runner flake clear up?',
            {
              turns: [
                turn(
                  tests,
                  'op-tests-1',
                  'Yes — 20/20 green after pinning the fixture server port cleanup.',
                  1900
                )
              ]
            }
          )
        ]
      : [])
  ]
  return buildScenario(messages)
}

/** Scenario 2: Off-page earlier parent placeholder (#56775) keeping recent replies grouped instead of floating to top. */
export function buildOffPageParentScenario() {
  const { release, tests } = FIXTURE_BOTS
  return buildScenario(
    [
      ownerMsg(
        'msg-offpage-followup',
        41,
        10,
        '@Release Bot Thanks — pinning those SHA-256 checksums to the release notes now.',
        {
          rootRequestId: 'msg-archived-root',
          rootSequence: 3,
          displayPlacement: {
            kind: 'attach',
            messageId: 'msg-archived-root',
            operationId: 'op-archived-release'
          }
        }
      ),
      ownerMsg(
        'msg-active-ws',
        42,
        12,
        '@Test Runner Can you check why the WebSocket reconnect test retried once on Linux?',
        {
          turns: [
            turn(
              tests,
              'op-tests-ws',
              'The mock socket closed before the heartbeat timer fired. Waiting on `close` instead of a fixed delay fixes the race.'
            )
          ]
        }
      )
    ],
    [
      {
        order: { after: 41, reply: 1 },
        turn: turn(
          release,
          'op-archived-release',
          'Linux AppImage and macOS notarization finished with zero warnings. Checksums are uploaded to the staging bucket.',
          4700
        )
      }
    ]
  )
}

/** Scenario 3: Collapsed ⊕ summary row, active rail ⊖, leaf with no ⊖, and depth > 3 continuation with code block. */
export function buildCollapsedAndDepthCapScenario() {
  const { release, reviewer, tests } = FIXTURE_BOTS
  const snippet = [
    'Looks clean and stays readable even past the depth-3 visual cap:',
    '',
    '```ts',
    'export type BotGroupDisplayPlacement =',
    "  | { kind: 'attach'; messageId: string; operationId?: string }",
    "  | { kind: 'root' }",
    '```'
  ].join('\n')
  return buildScenario([
    ownerMsg(
      'msg-collapsed-topic',
      1,
      0,
      '@Release Bot Archive the v2.3 hotfix branch once the tag is verified.',
      {
        turns: [
          turn(
            release,
            'op-collapsed-1',
            'Verified tag `v2.3.4` and archived the hotfix branch cleanly.',
            2400
          )
        ]
      }
    ),
    ownerMsg('msg-collapsed-reply', 2, 1, 'Great, closing out the milestone.', {
      displayPlacement: { kind: 'attach', messageId: 'msg-collapsed-topic' }
    }),
    ownerMsg(
      'msg-deep-root',
      3,
      4,
      '@Code Reviewer Can we tighten the display-placement validator before merging?',
      {
        turns: [
          turn(
            reviewer,
            'op-deep-1',
            'Let us reject cross-room message IDs and verify `operationId` belongs to the target message.',
            3900
          ),
          turn(
            tests,
            'op-deep-leaf',
            'Added a round-trip SQLite regression check for invalid placement payloads.',
            2100
          )
        ]
      }
    ),
    ownerMsg(
      'msg-deep-l2',
      4,
      6,
      '@Code Reviewer Should cycles break at the newest or oldest row?',
      {
        displayPlacement: { kind: 'attach', messageId: 'msg-deep-root', operationId: 'op-deep-1' },
        turns: [
          turn(
            reviewer,
            'op-deep-2',
            'Break cycles deterministically at the earliest sequence so the root order never shifts.',
            3300
          )
        ]
      }
    ),
    ownerMsg(
      'msg-deep-l4',
      5,
      8,
      'Agreed. Here is the exact helper signature I am keeping in `bot-group-display-placement.ts`:',
      {
        displayPlacement: { kind: 'attach', messageId: 'msg-deep-l2', operationId: 'op-deep-2' },
        turns: [turn(reviewer, 'op-deep-3', snippet, 2600)]
      }
    )
  ])
}

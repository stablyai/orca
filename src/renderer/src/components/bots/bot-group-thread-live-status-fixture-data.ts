import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  botGroupOwnerMessageBlocks,
  buildBotGroupThreadForest,
  DEFAULT_BOT_GROUP_MAX_VISUAL_DEPTH,
  type BotGroupMessage
} from '../../../../shared/bots/bot-group'
import type { NativeChatMessage } from '../../../../shared/native-chat/native-chat-types'
import type { OrchestrationSessionWorker } from '../../../../shared/orchestration-session-workers'
import type { BotGroupTurnSession } from './bot-group-turn-live-status'
import { FIXTURE_BOTS } from './bot-group-thread-tree-fixture-data'

export const LIVE_STATUS_FIXTURE_GROUP_ID = 'group-release-eng'

const FIXTURE_NOW = Date.now()
const BASE_TIME = Date.UTC(2026, 11, 11, 14, 20, 0)

function ownerMsg(
  id: string,
  sequence: number,
  minuteOffset: number,
  text: string,
  extra: Partial<BotGroupMessage> = {}
): BotGroupMessage {
  return {
    id,
    sequence,
    groupId: LIVE_STATUS_FIXTURE_GROUP_ID,
    createdAt: BASE_TIME + minuteOffset * 60_000,
    text,
    author: { kind: 'owner' },
    turns: [],
    ...extra
  }
}

function runningSession(
  operationId: string,
  startedAt: number,
  draftNote?: string
): BotGroupTurnSession {
  const turnItemId = `turn-item:${operationId}`
  const items: AgentJournalRenderItem[] = [
    {
      itemId: turnItemId,
      revision: 1,
      sequence: 1,
      observedAt: startedAt,
      body: { kind: 'turn', turnId: operationId, state: 'running', startedAt }
    },
    ...(draftNote
      ? [
          {
            itemId: `msg:${operationId}`,
            revision: 1,
            sequence: 2,
            observedAt: startedAt + 3_000,
            turnScope: { kind: 'turn' as const, turnItemId },
            body: {
              kind: 'message' as const,
              role: 'assistant' as const,
              blocks: [{ type: 'text' as const, text: draftNote }]
            }
          }
        ]
      : [])
  ]
  return { groupTurnItems: (id) => (id === operationId ? items : []) }
}

function makeWorker(
  dispatchId: string,
  title: string,
  agent: string | null,
  elapsedSeconds: number,
  state: OrchestrationSessionWorker['state'] = 'working'
): [string, OrchestrationSessionWorker] {
  return [
    dispatchId,
    {
      dispatchId,
      taskId: `task-${dispatchId}`,
      runId: 'run-release-24',
      title,
      agent,
      state,
      activity: state === 'working' ? 'working' : 'done',
      liveness: state === 'working' ? 'live' : 'exited',
      host: 'local',
      worktreeId: null,
      paneKey: null,
      chatSessionId: null,
      startedAt: FIXTURE_NOW - elapsedSeconds * 1_000,
      settledAt: state === 'working' ? null : FIXTURE_NOW - 5_000
    }
  ]
}

function buildForestAndOwners(messages: readonly BotGroupMessage[]) {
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
    forest: buildBotGroupThreadForest(messages, [], {
      maxVisualDepth: DEFAULT_BOT_GROUP_MAX_VISUAL_DEPTH
    }),
    ownerRows
  }
}

export function buildActiveResidentBotTurnScenario() {
  const { release, reviewer } = FIXTURE_BOTS
  const messages: BotGroupMessage[] = [
    ownerMsg(
      'msg-live-release',
      1,
      0,
      '@Release Bot @Code Reviewer Can we verify the v2.4 migration checklist and signed checksums before tagging?',
      {
        turns: [
          {
            ...release,
            operationId: 'op-release-done',
            reply: 'Signed macOS and Linux builds are staged. Waiting on the migration review.',
            outcome: 'success',
            durationMs: 4200
          },
          { ...reviewer, operationId: 'op-reviewer-running' }
        ]
      }
    ),
    ownerMsg(
      'msg-live-followup',
      2,
      1,
      '@Code Reviewer Double-check the SQLite WAL lock window on large workspaces as well.',
      {
        displayPlacement: {
          kind: 'attach',
          messageId: 'msg-live-release',
          operationId: 'op-reviewer-running'
        }
      }
    )
  ]
  return {
    ...buildForestAndOwners(messages),
    sessions: new Map<string, BotGroupTurnSession>([
      [
        reviewer.sessionId,
        runningSession(
          'op-reviewer-running',
          FIXTURE_NOW - 18_000,
          'Inspecting `bot-group-messages-db.ts` and measuring WAL checkpoint lock duration across 50k rows…'
        )
      ]
    ])
  }
}

export function buildWaitingOnWorkersScenario() {
  const { release, reviewer, tests } = FIXTURE_BOTS
  const messages: BotGroupMessage[] = [
    ownerMsg(
      'msg-workers-check',
      1,
      0,
      '@Release Bot @Test Runner Please kick off the release verification suite and macOS notarization audit.',
      {
        turns: [
          {
            ...release,
            operationId: 'op-release-waiting-one',
            reply:
              'Dispatched the notarization audit worker; will post the signed checksum bundle once it settles.',
            outcome: 'success',
            durationMs: 3800,
            workerDispatchIds: ['disp-notarize-1']
          },
          {
            ...tests,
            operationId: 'op-tests-waiting-two',
            reply:
              'Started two parallel verification workers covering Electron smoke tests and SQLite migration replay.',
            outcome: 'success',
            durationMs: 5100,
            workerDispatchIds: ['disp-e2e-1', 'disp-sqlite-2', 'disp-lint-done']
          }
        ]
      }
    ),
    ownerMsg('msg-workers-settled', 2, 4, '@Code Reviewer Confirm the changelog notes look good.', {
      turns: [
        {
          ...reviewer,
          operationId: 'op-reviewer-settled',
          reply: 'Changelog matches every merged PR and all workers have settled cleanly.',
          outcome: 'success',
          durationMs: 2400,
          workerDispatchIds: ['disp-changelog-done']
        }
      ]
    })
  ]
  return {
    ...buildForestAndOwners(messages),
    workersByDispatchId: new Map<string, OrchestrationSessionWorker>([
      makeWorker('disp-notarize-1', 'Audit macOS notarization bundle', 'claude', 42),
      makeWorker('disp-e2e-1', 'Run Electron desktop smoke suite', 'codex', 95),
      makeWorker('disp-sqlite-2', 'Replay SQLite migration fixtures', 'claude', 31),
      makeWorker('disp-lint-done', 'Check localization catalog', 'codex', 120, 'completed'),
      makeWorker('disp-changelog-done', 'Diff release notes', 'codex', 80, 'completed')
    ])
  }
}

export function buildCollapsedActiveSubtreeScenario() {
  const { release, reviewer, tests } = FIXTURE_BOTS
  const messages: BotGroupMessage[] = [
    ownerMsg(
      'msg-collapsed-running',
      1,
      0,
      '@Code Reviewer Audit the thread collapse focus restoration and live spinner geometry.',
      { turns: [{ ...reviewer, operationId: 'op-collapsed-running-turn' }] }
    ),
    ownerMsg(
      'msg-collapsed-workers-parent',
      2,
      2,
      '@Test Runner Run full cross-platform regression checks on the release branch.',
      {
        turns: [
          {
            ...tests,
            operationId: 'op-collapsed-workers-turn',
            reply: 'Dispatched Linux and macOS verification workers.',
            outcome: 'success',
            durationMs: 4100,
            workerDispatchIds: ['disp-col-1', 'disp-col-2']
          }
        ]
      }
    ),
    ownerMsg('msg-collapsed-workers-reply', 3, 3, 'Great, let me know as soon as both finish.', {
      displayPlacement: {
        kind: 'attach',
        messageId: 'msg-collapsed-workers-parent',
        operationId: 'op-collapsed-workers-turn'
      }
    }),
    ownerMsg(
      'msg-collapsed-quiet',
      4,
      5,
      '@Release Bot Archive the v2.3 hotfix branch once the tag is verified.',
      {
        turns: [
          {
            ...release,
            operationId: 'op-archived-done',
            reply: 'Tag v2.3.4 verified and hotfix branch archived cleanly.',
            outcome: 'success',
            durationMs: 2200
          }
        ]
      }
    )
  ]
  return {
    ...buildForestAndOwners(messages),
    sessions: new Map<string, BotGroupTurnSession>([
      [
        reviewer.sessionId,
        runningSession(
          'op-collapsed-running-turn',
          FIXTURE_NOW - 24_000,
          'Auditing focus transitions…'
        )
      ]
    ]),
    workersByDispatchId: new Map<string, OrchestrationSessionWorker>([
      makeWorker('disp-col-1', 'Linux headless fixture suite', 'codex', 64),
      makeWorker('disp-col-2', 'macOS packaged smoke check', 'claude', 47)
    ]),
    collapsedIds: new Set<string>([
      'msg-collapsed-running',
      'turn:op-collapsed-workers-turn',
      'msg-collapsed-quiet'
    ])
  }
}

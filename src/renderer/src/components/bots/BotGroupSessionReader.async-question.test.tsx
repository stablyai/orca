// @vitest-environment happy-dom
import { useCallback, useMemo, useState } from 'react'
import { act, cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { makeTestBot } from '../../../../shared/bots/bot.test-fixture'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type {
  AgentSessionHistoryPage,
  AgentSessionHistoryRequest,
  AgentSessionHistoryResult,
  AgentSessionSubscribeEvent
} from '../../../../shared/agent-session/agent-session-wire'
import { AGENT_SESSION_INITIAL_HISTORY_LIMIT } from '../../../../shared/agent-session/agent-session-wire'
import type { AgentSessionQueuedMessage } from '../../../../shared/agent-session/requests/agent-session-queued-message-wire'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { selectBotLinkPrompt } from '@/lib/agent-session/open/bot-link-item-target'
import { useAppStore } from '@/store'
import {
  NativeChatViewTabContext,
  releaseNativeChatViewTabs
} from '../native-chat/pane/ownership/native-chat-view-memory'
import { resetStructuredAgentSessionReadOwnersForTests } from '../native-chat/session/structured/read/structured-agent-session-read-owner-registry'
import { BotGroupApprovalDock } from './BotGroupApprovalDock'
import { BotGroupSessionReader, type BotGroupSession } from './BotGroupSessionReader'

const mocks = vi.hoisted(() => ({ call: vi.fn(), subscribe: vi.fn() }))

vi.mock('@/runtime/native-chat/requests/structured-agent-session-call', () => ({
  callStructuredAgentSession: mocks.call
}))
vi.mock('@/runtime/native-chat/requests/structured-agent-session-subscriptions', () => ({
  subscribeStructuredAgentSession: mocks.subscribe,
  subscribeStructuredAgentSessionStatus: vi.fn(async () => ({ unsubscribe: () => {} })),
  subscribeStructuredAgentSessionTurnCompletions: vi.fn(async () => ({ unsubscribe: () => {} }))
}))
vi.mock('@/attention/agent-subject-read-actions', () => ({
  notifyStructuredAttentionView: vi.fn(),
  sameStructuredReadTarget: () => false
}))

const TARGET: RuntimeClientTarget = { kind: 'local' }
const EPOCH = 'epoch-1'
const TAB = { tabId: 'tab-reader', worktreeId: 'wt-reader' }
const SESSION = 'bot-group-member-b'
const NO_OPERATIONS: readonly string[] = []

type SyntheticJournal = {
  items: AgentJournalRenderItem[]
  submissions: AgentJournalSubmission[]
  operationIds: string[]
  queuedMessages?: AgentSessionQueuedMessage[] | null
}

function askItem(
  id: string,
  sequence: number,
  questions: { title: string; options?: string[] }[]
): AgentJournalRenderItem {
  return {
    itemId: id,
    revision: 1,
    sequence,
    observedAt: sequence,
    body: {
      kind: 'message',
      role: 'assistant',
      blocks: [
        {
          type: 'tool-call',
          name: 'request_user_input_async',
          callId: `call-${id}`,
          input: { questions }
        }
      ]
    }
  }
}

function textItem(id: string, sequence: number, text: string): AgentJournalRenderItem {
  return {
    itemId: id,
    revision: 1,
    sequence,
    observedAt: sequence,
    body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] }
  }
}

function pageForSlice(
  sessionId: string,
  journal: SyntheticJournal,
  slice: AgentJournalRenderItem[],
  direction: 'tail' | 'before',
  hasOlder: boolean,
  queuedMessages?: AgentSessionQueuedMessage[] | null
): AgentSessionHistoryPage {
  const itemIds = new Set(slice.map((item) => item.itemId))
  const submissions = journal.submissions.filter((sub) =>
    itemIds.has(agentJournalSubmissionKey(sub.clientMessageId))
  )
  const head = journal.items.at(-1)!
  const oldest = slice[0]
  const newest = slice.at(-1)
  return {
    sessionId,
    epoch: EPOCH,
    fence: 1,
    direction,
    items: slice,
    removedItemIds: [],
    submissions,
    window: {
      oldest: oldest ? { epoch: EPOCH, sequence: oldest.sequence } : null,
      newest: newest ? { epoch: EPOCH, sequence: newest.sequence } : null,
      nextCursor: oldest
        ? { epoch: EPOCH, sequence: oldest.sequence }
        : { epoch: EPOCH, sequence: 0 }
    },
    liveCursor: { epoch: EPOCH, sequence: head.sequence },
    hasOlder,
    hasNewer: direction === 'before',
    latestTurn: null,
    working: false,
    ...(queuedMessages !== undefined ? { queuedMessages } : {})
  }
}

function isHistoryRequest(value: unknown): value is AgentSessionHistoryRequest {
  return typeof value === 'object' && value !== null && 'sessionId' in value && 'direction' in value
}

function isEarlierOperationsQuery(
  value: unknown
): value is { operationIds: string[]; beforeSequence: number } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'operationIds' in value &&
    Array.isArray(value.operationIds) &&
    'beforeSequence' in value &&
    typeof value.beforeSequence === 'number'
  )
}

function installServer(
  sessionId: string,
  journal: SyntheticJournal,
  options: {
    onBeforeRequest?: (
      req: AgentSessionHistoryRequest,
      resolveDefault: () => AgentSessionHistoryResult
    ) => Promise<AgentSessionHistoryResult> | AgentSessionHistoryResult
  } = {}
) {
  const historyRequests: AgentSessionHistoryRequest[] = []
  let subscriberCallback: ((event: AgentSessionSubscribeEvent) => void) | null = null

  mocks.subscribe.mockImplementation(
    async (
      _target: RuntimeClientTarget,
      _params: unknown,
      onEvent: (event: AgentSessionSubscribeEvent) => void
    ) => {
      subscriberCallback = onEvent
      const head = journal.items.at(-1)!
      queueMicrotask(() => {
        onEvent({
          type: 'batch',
          sessionId,
          batch: {
            cursor: { epoch: EPOCH, sequence: head.sequence },
            items: [],
            removedItemIds: [],
            submissions: []
          },
          fence: 1,
          working: false,
          latestTurn: null
        })
      })
      return { unsubscribe: () => {} }
    }
  )

  mocks.call.mockImplementation(
    async (_target: RuntimeClientTarget, method: string, params: unknown) => {
      if (method === 'agentSession.history' && isHistoryRequest(params)) {
        const req = params
        historyRequests.push(req)
        const resolveDefault = (): AgentSessionHistoryResult => {
          const limit = req.limit ?? AGENT_SESSION_INITIAL_HISTORY_LIMIT
          if (req.direction === 'tail') {
            const slice = journal.items.slice(-limit)
            return {
              ok: true,
              page: pageForSlice(
                sessionId,
                journal,
                slice,
                'tail',
                slice[0]!.sequence > 1,
                journal.queuedMessages
              )
            }
          }
          if (req.direction === 'before') {
            const beforeSeq = req.cursor?.sequence ?? 0
            const eligible = journal.items.filter((item) => item.sequence < beforeSeq)
            const slice = eligible.slice(-limit)
            return {
              ok: true,
              page: pageForSlice(
                sessionId,
                journal,
                slice,
                'before',
                slice.length > 0 && slice[0]!.sequence > 1
              )
            }
          }
          throw new Error(`unexpected direction ${req.direction}`)
        }
        if (req.direction === 'before' && options.onBeforeRequest) {
          return options.onBeforeRequest(req, resolveDefault)
        }
        return resolveDefault()
      }
      if (method === 'agentSession.earlierOperations' && isEarlierOperationsQuery(params)) {
        let earliest: number | null = null
        for (const opId of params.operationIds) {
          const sub = journal.submissions.find((candidate) => candidate.clientMessageId === opId)
          if (!sub || sub.dispatchState !== 'accepted') {
            continue
          }
          const promptKey = agentJournalSubmissionKey(sub.clientMessageId)
          for (const item of journal.items) {
            const matches =
              item.itemId === promptKey ||
              item.itemId === sub.providerItemId ||
              (item.body.kind === 'turn' && item.body.userItemId === promptKey)
            if (
              matches &&
              item.sequence < params.beforeSequence &&
              (earliest === null || item.sequence < earliest)
            ) {
              earliest = item.sequence
            }
          }
        }
        return { earliestSequence: earliest }
      }
      if (method === 'agentSession.options') {
        return { options: {}, capabilities: {} }
      }
      return {}
    }
  )

  return {
    historyRequests,
    emitEvent: (event: AgentSessionSubscribeEvent) => subscriberCallback?.(event)
  }
}

function mountReader(
  sessionId: string,
  operationIds: readonly string[],
  options: { chosen?: boolean; visible?: boolean } = {}
) {
  const box: { current: BotGroupSession | null } = { current: null }
  const view = render(
    <BotGroupSessionReader
      target={TARGET}
      turn={{ sessionId, agent: 'codex', operationIds }}
      chosen={options.chosen ?? false}
      visible={options.visible ?? true}
      report={(_id, session) => {
        box.current = session
      }}
    />
  )
  return { box, view }
}

const announcement = (): string => document.querySelector('[role="status"]')?.textContent ?? ''

const card = (): HTMLElement | null =>
  document.querySelector<HTMLElement>('[data-native-chat-question-card]')

const BOT = makeTestBot({ id: 'bot-b', name: 'B' })
const GROUP = {
  members: [{ botId: 'bot-b', sessionId: SESSION }],
  replyMode: { kind: 'mentions' },
  remoteMembers: []
} as unknown as Pick<BotGroup, 'members' | 'replyMode' | 'remoteMembers'>

function RoomHarness({
  sessionId,
  operationIds,
  onSession
}: {
  sessionId: string
  operationIds: readonly string[]
  onSession?: (session: BotGroupSession | null) => void
}): React.JSX.Element {
  const [sessions, setSessions] = useState<ReadonlyMap<string, BotGroupSession>>(() => new Map())
  const report = useCallback(
    (id: string, session: BotGroupSession | null) => {
      onSession?.(session)
      setSessions((current) => {
        if (session ? current.get(id) === session : !current.has(id)) {
          return current
        }
        const next = new Map(current)
        if (session) {
          next.set(id, session)
        } else {
          next.delete(id)
        }
        return next
      })
    },
    [onSession]
  )
  const turn = useMemo(
    () => ({ sessionId, agent: 'codex' as const, operationIds }),
    [sessionId, operationIds]
  )
  return (
    <NativeChatViewTabContext value={TAB}>
      <TooltipProvider>
        <BotGroupSessionReader target={TARGET} turn={turn} visible report={report} />
        <BotGroupApprovalDock
          group={GROUP}
          messages={[]}
          sessions={sessions}
          bots={[BOT]}
          post={async () => null}
          isPosting={false}
          onError={() => {}}
          isVisible
          isFocusedGroup
        />
      </TooltipProvider>
    </NativeChatViewTabContext>
  )
}

beforeEach(() => {
  mocks.call.mockReset()
  mocks.subscribe.mockReset()
  resetStructuredAgentSessionReadOwnersForTests()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: view memory reads only the tab id.
  useAppStore.setState({ unifiedTabsByWorktree: { [TAB.worktreeId]: [{ id: TAB.tabId } as Tab] } })
})

afterEach(() => {
  cleanup()
  releaseNativeChatViewTabs([TAB.tabId])
  resetStructuredAgentSessionReadOwnersForTests()
})

describe('BotGroupSessionReader async question announcements and jump', () => {
  it('stays silent on the first screen', async () => {
    const journal: SyntheticJournal = {
      items: [
        askItem('row-first', 1, [{ title: 'Already waiting?' }]),
        textItem('row-2', 2, 'Still working.')
      ],
      submissions: [],
      operationIds: []
    }
    installServer(SESSION, journal)
    const { box } = mountReader(SESSION, [])

    await waitFor(() => {
      expect(box.current?.journalItems.length).toBe(2)
      expect(box.current?.asyncQuestion?.prompt.questions[0]?.question).toBe('Already waiting?')
    })
    expect(announcement()).toBe('')
  })

  it('stays silent for a question loaded on an older page', async () => {
    const promptId = agentJournalSubmissionKey('op-old')
    const items: AgentJournalRenderItem[] = [
      {
        itemId: 'turn-old',
        revision: 1,
        sequence: 1,
        observedAt: 1,
        body: {
          kind: 'turn',
          turnId: 'turn-old',
          state: 'completed',
          userItemId: promptId,
          startedAt: 1,
          outcome: 'success',
          completedAt: 2
        }
      },
      {
        itemId: promptId,
        revision: 1,
        sequence: 2,
        observedAt: 2,
        turnScope: { kind: 'turn', turnItemId: 'turn-old' },
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Old prompt' }] }
      },
      askItem('row-old', 3, [{ title: 'Older question?' }]),
      ...Array.from({ length: 77 }, (_, index) =>
        textItem(`row-${index + 4}`, index + 4, `Row ${index + 4}`)
      )
    ]
    const journal: SyntheticJournal = {
      items,
      submissions: [
        {
          clientMessageId: 'op-old',
          fence: 1,
          payloadFingerprint: 'fp-old',
          dispatchState: 'accepted',
          providerItemId: promptId,
          reason: null,
          submittedAt: 1,
          resolvedAt: 2
        }
      ],
      operationIds: ['op-old']
    }
    const gate: { release: (() => void) | null } = { release: null }
    installServer(SESSION, journal, {
      onBeforeRequest: (_req, resolveDefault) => {
        if (gate.release === null) {
          return new Promise((resolve) => {
            gate.release = () => resolve(resolveDefault())
          })
        }
        return resolveDefault()
      }
    })
    const { box } = mountReader(SESSION, ['op-old'])

    await waitFor(() => {
      expect(box.current?.journalItems.length).toBe(AGENT_SESSION_INITIAL_HISTORY_LIMIT)
      expect(gate.release).not.toBeNull()
    })
    expect(announcement()).toBe('')
    await act(async () => {
      gate.release?.()
    })
    await waitFor(() => {
      expect(box.current?.journalItems.length).toBe(80)
      expect(box.current?.asyncQuestion?.prompt.questions[0]?.question).toBe('Older question?')
    })
    expect(announcement()).toBe('')
  })

  it('announces a non-current member new question once', async () => {
    const first = textItem('row-1', 1, 'Hello')
    const journal: SyntheticJournal = { items: [first], submissions: [], operationIds: [] }
    const server = installServer(SESSION, journal)
    const { box } = mountReader(SESSION, [], { chosen: false })

    await waitFor(() => {
      expect(box.current?.journalItems.length).toBe(1)
    })
    expect(announcement()).toBe('')

    const ask = askItem('row-new', 2, [{ title: 'New member question?' }])
    act(() => {
      server.emitEvent({
        type: 'snapshot',
        sessionId: SESSION,
        fence: 2,
        page: pageForSlice(
          SESSION,
          { ...journal, items: [first, ask] },
          [first, ask],
          'tail',
          false
        )
      })
    })
    await waitFor(() => {
      expect(announcement()).toBe('New member question?')
    })

    const later = textItem('row-3', 3, 'Working on it.')
    act(() => {
      server.emitEvent({
        type: 'snapshot',
        sessionId: SESSION,
        fence: 3,
        page: pageForSlice(
          SESSION,
          { ...journal, items: [first, ask, later] },
          [first, ask, later],
          'tail',
          false
        )
      })
    })
    await waitFor(() => {
      expect(box.current?.journalItems.length).toBe(3)
    })
    expect(announcement()).toBe('New member question?')
  })

  it('jumps to the third step for duplicate question text, keeps the draft, and restores a queued question', async () => {
    const queued: AgentSessionQueuedMessage = {
      messageId: 'queued-x',
      position: 0,
      state: 'waiting',
      body: {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: '> Hidden question?\n\nHidden yes' }]
      }
    }
    const items = [
      askItem('row-a', 1, [
        { title: 'Ship the release?', options: ['Ship A', 'Hold A'] },
        { title: 'Which build?', options: ['Canary', 'Stable'] }
      ]),
      askItem('row-x', 2, [{ title: 'Hidden question?', options: ['Hidden yes', 'Hidden no'] }]),
      askItem('row-b', 3, [
        { title: 'Ship the release?', options: ['Ship B', 'Hold B'] },
        { title: 'Which channel?', options: ['Beta', 'General'] }
      ])
    ]
    const journal: SyntheticJournal = {
      items,
      submissions: [],
      operationIds: [],
      queuedMessages: [queued]
    }
    const server = installServer(SESSION, journal)
    const box: { current: BotGroupSession | null } = { current: null }
    render(
      <RoomHarness
        sessionId={SESSION}
        operationIds={NO_OPERATIONS}
        onSession={(session) => {
          box.current = session
        }}
      />
    )

    await waitFor(() => {
      expect(card()?.textContent).toContain('1 of 4')
    })
    expect(box.current?.asyncQuestion?.stepForRow('row-b')).toBe(2)
    expect(box.current?.asyncQuestion?.stepForRow('row-x')).toBeNull()
    const option = card()!.querySelector<HTMLButtonElement>('button[aria-pressed]')!
    act(() => option.click())
    act(() => {
      selectBotLinkPrompt(SESSION, undefined, 'row-b')
    })
    await waitFor(() => {
      expect(card()?.textContent).toContain('3 of 4')
    })
    act(() => card()!.querySelector<HTMLButtonElement>('[data-native-chat-question-step]')!.click())
    act(() => card()!.querySelector<HTMLButtonElement>('[data-native-chat-question-step]')!.click())
    expect(card()?.textContent).toContain('1 of 4')
    expect(card()!.querySelector('button[aria-pressed="true"]')?.textContent).toContain('Ship A')

    act(() => {
      server.emitEvent({
        type: 'snapshot',
        sessionId: SESSION,
        fence: 2,
        page: pageForSlice(SESSION, journal, items, 'tail', false, null)
      })
    })
    await waitFor(() => {
      expect(card()?.textContent).toContain('1 of 5')
      expect(box.current?.asyncQuestion?.prompt.questions).toHaveLength(5)
      expect(box.current?.asyncQuestion?.stepForRow('row-b')).toBe(3)
    })
    act(() => {
      selectBotLinkPrompt(SESSION, undefined, 'row-b')
    })
    await waitFor(() => {
      expect(card()?.textContent).toContain('4 of 5')
    })
  })
})

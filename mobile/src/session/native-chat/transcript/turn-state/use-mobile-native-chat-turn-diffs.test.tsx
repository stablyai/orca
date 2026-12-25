import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../../../../../../src/shared/agent-session/journal/agent-session-journal-types'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import type { NativeChatTurnJournal } from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-turn-membership'
import type { MobileNativeChatTurnDisclosureInput } from './mobile-native-chat-turn-disclosure-types'
import { useMobileNativeChatTurnDiffs } from './use-mobile-native-chat-turn-diffs'
import { useMobileNativeChatTurnDisclosure } from './use-mobile-native-chat-turn-disclosure'

type Disclosure = ReturnType<typeof useMobileNativeChatTurnDisclosure>
type TurnDiffs = ReturnType<typeof useMobileNativeChatTurnDiffs>

let tree: ReactTestRenderer | null = null
afterEach(() => {
  act(() => tree?.unmount())
  tree = null
})

function row(
  id: string,
  role: NativeChatMessage['role'],
  blocks: NativeChatMessage['blocks'],
  extra: Partial<NativeChatMessage> = {}
): NativeChatMessage {
  return { id, role, blocks, timestamp: 1_000, source: 'transcript', ...extra }
}

const say = (id: string, role: NativeChatMessage['role'], text: string): NativeChatMessage =>
  row(id, role, [{ type: 'text', text }])

const edit = (id: string, path: string): NativeChatMessage =>
  row(id, 'assistant', [
    { type: 'tool-call', name: 'Diff', input: { path } },
    { type: 'tool-result', output: '@@ -1 +1 @@\n-old\n+new' }
  ])

const ask = say('ask', 'user', 'Update the page.')
const change = edit('change', 'page.html')
const next = say('next', 'user', 'Now the styles.')
const nextChange = edit('next-change', 'page.css')
const nextReply = say('next-reply', 'assistant', 'Looking.')

type TurnState = Pick<
  Extract<AgentJournalRenderItem['body'], { kind: 'turn' }>,
  'state' | 'outcome'
>
const RUNNING: TurnState = { state: 'running' }
const DONE: TurnState = { state: 'completed', outcome: 'success' }

function journal(
  entries: readonly [string, AgentJournalRenderItem['body'], string | null][],
  working?: boolean
): NativeChatTurnJournal {
  return {
    items: entries.map(([itemId, body, turnItemId], index) => ({
      itemId,
      body,
      turnScope: turnItemId === null ? { kind: 'thread' } : { kind: 'turn', turnItemId },
      revision: 1,
      sequence: index + 1,
      observedAt: 1_000
    })),
    submissions: [],
    ...(working === undefined ? {} : { working })
  }
}

const said = (role: 'user' | 'assistant'): AgentJournalRenderItem['body'] => ({
  kind: 'message',
  role,
  blocks: []
})

const turnOf = (
  turnId: string,
  userItemId: string,
  state: TurnState
): AgentJournalRenderItem['body'] => ({
  kind: 'turn',
  turnId,
  userItemId,
  startedAt: 1_000,
  ...state
})

const oneTurn = (state: TurnState, working?: boolean): NativeChatTurnJournal =>
  journal(
    [
      [ask.id, said('user'), 'turn-1'],
      ['turn-1', turnOf('turn-1', ask.id, state), 'turn-1'],
      [change.id, said('assistant'), 'turn-1']
    ],
    working
  )

describe('changed files under the turns of a phone chat', () => {
  let latest: Disclosure | null = null
  function Probe(input: Partial<MobileNativeChatTurnDisclosureInput>): null {
    latest = useMobileNativeChatTurnDisclosure({
      messages: [],
      enabled: true,
      isWorking: true,
      workingStartedAt: 1_000,
      settledTurns: null,
      scopeKey: 'chat',
      ...input
    })
    return null
  }
  function disclose(input: Partial<MobileNativeChatTurnDisclosureInput>): Disclosure {
    act(() => {
      if (tree) {
        tree.update(createElement(Probe, input))
      } else {
        tree = create(createElement(Probe, input))
      }
    })
    return latest!
  }
  const drawn = (turns: Disclosure): string[] =>
    turns.listMessages.flatMap((message, index) =>
      turns.resolveRow(index, message).turnDiff ? [message.id] : []
    )
  const messages = [ask, change]

  it('waits for the running turn to settle, reserving no space for it meanwhile', () => {
    const live = { messages, turnJournal: oneTurn(RUNNING, true) }
    const running = disclose(live)
    expect(drawn(running)).toEqual([])
    const gapWhileRunning = running.footerGap
    expect(disclose({ ...live, showsTurnDiffs: false }).footerGap).toBe(gapWhileRunning)

    const settled = { messages, isWorking: false, turnJournal: oneTurn(DONE, false) }
    const done = disclose(settled)
    expect(drawn(done)).toEqual([change.id])
    const gapWhenDone = done.footerGap
    expect(disclose({ ...settled, showsTurnDiffs: false }).footerGap).toBeLessThan(gapWhenDone)
  })

  it('follows the session’s working state when the host states none', () => {
    expect(drawn(disclose({ messages }))).toEqual([])
    expect(drawn(disclose({ messages, isWorking: false }))).toEqual([change.id])
    expect(drawn(disclose({ messages, turnJournal: oneTurn(RUNNING) }))).toEqual([])
  })

  it('keeps a finished turn’s files through the gap before a queued send starts', () => {
    expect(drawn(disclose({ messages, turnJournal: oneTurn(DONE, false) }))).toEqual([change.id])
  })

  it.each(['cancellation', 'failure'] as const)('shows the files a turn left on %s', (outcome) => {
    const turnJournal = oneTurn(RUNNING, true)
    expect(drawn(disclose({ messages, turnJournal, stopping: true }))).toEqual([])
    // The Stop did not take: the turn still runs.
    expect(drawn(disclose({ messages, turnJournal, stopping: false }))).toEqual([])
    const ended = oneTurn({ state: 'interrupted', outcome }, false)
    expect(drawn(disclose({ messages, turnJournal: ended, isWorking: false }))).toEqual([change.id])
  })

  it('shows the files of a turn whose record never ended once its host stops working', () => {
    const turnJournal = oneTurn(RUNNING, false)
    expect(drawn(disclose({ messages, turnJournal, stopping: true }))).toEqual([change.id])
    expect(drawn(disclose({ messages, turnJournal, isWorking: false }))).toEqual([change.id])
  })

  it('hands over from the running turn to the queued prompt behind it', () => {
    const queued = journal(
      [
        [ask.id, said('user'), 'turn-1'],
        ['turn-1', turnOf('turn-1', ask.id, RUNNING), 'turn-1'],
        [change.id, said('assistant'), 'turn-1'],
        [next.id, said('user'), null]
      ],
      true
    )
    const waiting: NativeChatMessage = { ...next, queued: true }
    expect(drawn(disclose({ messages: [ask, change, waiting], turnJournal: queued }))).toEqual([])

    const second = (state: TurnState, working: boolean): NativeChatTurnJournal =>
      journal(
        [
          [ask.id, said('user'), 'turn-1'],
          ['turn-1', turnOf('turn-1', ask.id, DONE), 'turn-1'],
          [change.id, said('assistant'), 'turn-1'],
          [next.id, said('user'), 'turn-2'],
          ['turn-2', turnOf('turn-2', next.id, state), 'turn-2'],
          [nextChange.id, said('assistant'), 'turn-2']
        ],
        working
      )
    const both = [ask, change, next, nextChange]
    expect(drawn(disclose({ messages: both, turnJournal: second(RUNNING, true) }))).toEqual([
      change.id
    ])
    expect(
      drawn(disclose({ messages: both, turnJournal: second(DONE, false), isWorking: false }))
    ).toEqual([change.id, nextChange.id])
  })

  // Merging reads every turn's edits; on the drawn ones, rows would merge mid-turn and split at its end.
  it('merges event rows the same while a turn with edits runs and after it settles', () => {
    const start = (id: string): NativeChatMessage =>
      row(id, 'system', [{ type: 'text', text: 'Started a worker' }], {
        agentStart: true,
        agentStartDispatchId: 'dispatch-1'
      })
    const rows = [ask, change, start('start'), start('restart')]
    const events = (state: TurnState, working: boolean): NativeChatTurnJournal =>
      journal(
        [
          [ask.id, said('user'), 'turn-1'],
          ['turn-1', turnOf('turn-1', ask.id, state), 'turn-1'],
          [change.id, said('assistant'), 'turn-1'],
          ['start', { kind: 'status', text: 'Started a worker' }, 'turn-1'],
          ['restart', { kind: 'status', text: 'Started a worker' }, null]
        ],
        working
      )
    const listed = (turns: Disclosure): string[] => turns.listMessages.map((message) => message.id)
    const all = [ask.id, change.id, 'start', 'restart']

    const running = disclose({ messages: rows, turnJournal: events(RUNNING, true) })
    expect(listed(running)).toEqual(all)
    expect(drawn(running)).toEqual([])
    const settled = disclose({
      messages: rows,
      turnJournal: events(DONE, false),
      isWorking: false
    })
    expect(listed(settled)).toEqual(all)
    expect(drawn(settled)).toEqual(['start'])
  })
})

describe('the turn diff maps', () => {
  const rows = [ask, change, next, nextReply]
  const turnKeys = [ask.id, ask.id, next.id, next.id]
  let latest: TurnDiffs | null = null
  function Probe({ running, shown = true }: { running?: string; shown?: boolean }): null {
    latest = useMobileNativeChatTurnDiffs(rows, true, shown, turnKeys, undefined, {
      liveTurnKey: running,
      isWorking: running !== undefined,
      hostWorking: undefined
    })
    return null
  }
  function read(props: { running?: string; shown?: boolean }): TurnDiffs {
    act(() => {
      if (tree) {
        tree.update(createElement(Probe, props))
      } else {
        tree = create(createElement(Probe, props))
      }
    })
    return latest!
  }

  it('shares one map unless the running turn has edits to leave out', () => {
    const idle = read({})
    expect([...idle.turnDiffs.keys()]).toEqual([change.id])
    expect(idle.drawnDiffs).toBe(idle.turnDiffs)

    const withoutEdits = read({ running: next.id })
    expect([...withoutEdits.turnDiffs.keys()]).toEqual([change.id])
    expect(withoutEdits.drawnDiffs).toBe(withoutEdits.turnDiffs)

    const withEdits = read({ running: ask.id })
    expect([...withEdits.turnDiffs.keys()]).toEqual([change.id])
    expect([...withEdits.drawnDiffs.keys()]).toEqual([])
  })

  it('is empty when the chat shows no turn diffs', () => {
    const hidden = read({ running: ask.id, shown: false })
    expect(hidden.turnDiffs.size).toBe(0)
    expect(hidden.drawnDiffs).toBe(hidden.turnDiffs)
  })
})

import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../../../../../../src/shared/agent-session/journal/agent-session-journal-types'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { useMobileNativeChatTurnDisclosure } from './use-mobile-native-chat-turn-disclosure'
import type { MobileNativeChatTurnDisclosureInput } from './mobile-native-chat-turn-disclosure-types'

type Disclosure = ReturnType<typeof useMobileNativeChatTurnDisclosure>

const ask: NativeChatMessage = {
  id: 'user-1',
  role: 'user',
  blocks: [{ type: 'text', text: 'Why does the sample report stop early?' }],
  timestamp: 1_000,
  source: 'transcript'
}
const reply: NativeChatMessage = {
  id: 'assistant-1',
  role: 'assistant',
  blocks: [{ type: 'text', text: 'Looking into it.' }],
  timestamp: 2_000,
  source: 'transcript'
}
const reasoning: NativeChatMessage = {
  id: 'reasoning-1',
  role: 'reasoning',
  blocks: [{ type: 'text', text: 'Checking the sample report first.' }],
  timestamp: 2_000,
  source: 'transcript'
}

const commands: NativeChatMessage = {
  id: 'assistant-run',
  role: 'assistant',
  blocks: [
    {
      type: 'tool-call',
      name: 'Bash',
      input: { command: 'pnpm test' },
      callId: 'c1',
      state: 'running'
    }
  ],
  timestamp: 3_000,
  source: 'transcript'
}
const answer: NativeChatMessage = {
  id: 'assistant-2',
  role: 'assistant',
  blocks: [{ type: 'text', text: 'The report stops at the first empty row.' }],
  timestamp: 4_000,
  source: 'transcript'
}

let tree: ReactTestRenderer | null = null
afterEach(() => {
  act(() => tree?.unmount())
  tree = null
})

function disclose(
  messages: NativeChatMessage[],
  input: Partial<MobileNativeChatTurnDisclosureInput> = {},
  then?: (latest: Disclosure) => void
): Disclosure {
  let latest: Disclosure | null = null
  function Probe(): null {
    latest = useMobileNativeChatTurnDisclosure({
      messages,
      enabled: true,
      isWorking: true,
      workingStartedAt: 1_000,
      settledTurns: null,
      scopeKey: 'chat',
      ...input
    })
    return null
  }
  act(() => {
    tree = create(createElement(Probe))
  })
  act(() => then?.(latest!))
  return latest!
}

function turnRow(turns: Disclosure) {
  const index = turns.listMessages.findIndex((message) => message.id === ask.id)
  return turns.resolveRow(index, ask)
}

it('hides a bare "Working…" right under the running turn line, which spins in its place', () => {
  const turns = disclose([ask])

  // Kept mounted and empty, so its live region is there when the first step fills it.
  expect(turns.liveLine).toMatchObject({ hidden: true })
  expect(turnRow(turns).turnStatus).not.toBeNull()
  expect(turnRow(turns).turnStatusLive).toBe(true)
})

it('keeps a real step under the running turn line, across its hairline', () => {
  const turns = disclose([ask], { activityText: 'Reading 3 files' })

  expect(turns.liveLine).toMatchObject({
    activityText: 'Reading 3 files',
    hidden: false
  })
  expect(turnRow(turns).turnStatusLive).toBeUndefined()
})

it('keeps a thinking line under the running turn line', () => {
  const turns = disclose([ask], { thinking: true })

  expect(turns.liveLine).toMatchObject({ thinking: true, hidden: false })
  expect(turnRow(turns).turnStatusLive).toBeUndefined()
})

it('keeps the live reasoning line under the hairline; its own row draws nothing between them', () => {
  const turns = disclose([ask, reasoning], { thinking: true })

  expect(turns.liveLine?.reasoning?.message.id).toBe(reasoning.id)
  expect(turns.resolveRow(turns.listMessages.indexOf(reasoning), reasoning).reasoningIsLive).toBe(
    true
  )
  expect(turnRow(turns).turnStatusLive).toBeUndefined()
})

it('hides "Waiting for <agent>…" right under the running turn line too, and shows the step once one lands', () => {
  // The line would name the agent here: nothing has answered the message yet.
  const waiting = disclose([ask])
  expect(waiting.liveLine).toMatchObject({ awaitsAgent: true, hidden: true })
  expect(turnRow(waiting).turnStatusLive).toBe(true)

  const stepping = disclose([ask], { activityText: 'Reading 3 files' })
  expect(stepping.liveLine).toMatchObject({ awaitsAgent: true, hidden: false })
  expect(turnRow(stepping).turnStatusLive).toBeUndefined()
})

it('keeps the bare line when rows lie between it and the turn line', () => {
  const turns = disclose([ask, reply])

  expect(turns.liveLine).toMatchObject({ activityText: null, hidden: false })
  expect(turnRow(turns).turnStatusLive).toBeUndefined()
})

it('draws no live line and no spinner once the turn has ended', () => {
  const turns = disclose([ask, reply], { isWorking: false })

  expect(turns.liveLine).toBeNull()
  expect(turnRow(turns).turnStatusLive).toBeUndefined()
})

it('hides item comments and status moves on mobile while keeping Needs you asks', () => {
  const item = { uid: 'item-1', number: 1, title: 'Release gate' }
  const ownerNote: NativeChatMessage = {
    id: 'owner-note',
    role: 'system',
    source: 'transcript',
    timestamp: 1_500,
    blocks: [],
    botItemNote: {
      noteId: 'm1',
      by: 'owner',
      entries: [
        { ...item, status: 'working', event: 'status', from: 'needs_you', to: 'working' },
        { ...item, status: 'working', event: 'commented', text: 'Ship it.' }
      ]
    }
  }
  const askNote: NativeChatMessage = {
    id: 'ask-note',
    role: 'system',
    source: 'transcript',
    timestamp: 1_600,
    blocks: [],
    botItemNote: {
      noteId: 'w2',
      by: 'bot',
      entries: [
        {
          ...item,
          status: 'needs_you',
          event: 'commented',
          text: 'Ship today?',
          question: { id: 'e2', text: 'Ship today?' }
        },
        { ...item, status: 'needs_you', event: 'status', from: 'working', to: 'needs_you' }
      ]
    }
  }

  const turns = disclose([ask, ownerNote, askNote], { isWorking: false })
  expect(turns.listMessages.find((row) => row.id === 'owner-note')?.botItemNote).toBeUndefined()
  expect(turns.listMessages.find((row) => row.id === 'ask-note')?.botItemNote).toEqual(
    askNote.botItemNote
  )
})

it('drops a provider step that only repeats the live tool run drawn last', () => {
  const repeated = disclose([ask, reply, commands], { activityText: 'Running a command' })
  expect(repeated.liveLine).toMatchObject({ activityText: 'Running a command', hidden: true })

  // Once the agent says something after the run, the step is news again.
  const after = disclose([ask, reply, commands, answer], { activityText: 'Running a command' })
  expect(after.liveLine).toMatchObject({ hidden: false })
})

it("gives copy and ⋯ only to a settled turn's last words", () => {
  const rows = [ask, reply, commands, answer]
  const meta = (turns: Disclosure) =>
    [reply, answer].map((row) => turns.resolveRow(turns.listMessages.indexOf(row), row).withoutMeta)

  expect(meta(disclose(rows, { isWorking: false }))).toEqual([true, false])
  expect(meta(disclose(rows))).toEqual([true, true])
})

describe('where the turn line draws', () => {
  // Each drawn row in order, with the turn line where it sits among them.
  const drawn = (turns: Disclosure) =>
    turns.listMessages.flatMap((message, index) => {
      const row = turns.resolveRow(index, message)
      const content = row.foldedAway || row.joinsWorkRun ? [] : [message.id]
      return !row.turnStatus
        ? content
        : row.turnStatusWithin
          ? [`${message.id} words`, 'line', `${message.id} steps`]
          : row.turnStatusAbove
            ? ['line', ...content]
            : [...content, 'line']
    })
  const settled = (verdict: 'success' | 'cancellation') => ({
    isWorking: false,
    settledTurns: new Map([[ask.id, { startedAt: 1_000, workedSeconds: 8, verdict }]])
  })

  it('draws a plain answer with no line, so nothing above it goes when the turn ends', () => {
    expect(drawn(disclose([ask]))).toEqual([ask.id, 'line'])
    expect(drawn(disclose([ask, reply]))).toEqual([ask.id, reply.id])
    expect(drawn(disclose([ask, reply], settled('success')))).toEqual([ask.id, reply.id])
  })

  it('draws the line at the first step, never above words already read', () => {
    expect(drawn(disclose([ask, commands]))).toEqual([ask.id, 'line', commands.id])
    expect(drawn(disclose([ask, reply, commands]))).toEqual([ask.id, reply.id, 'line', commands.id])
    expect(drawn(disclose([ask, reply, commands, answer]))).toEqual([
      ask.id,
      reply.id,
      'line',
      commands.id,
      answer.id
    ])
    expect(drawn(disclose([ask, reply, commands, answer], settled('success')))).toEqual([
      ask.id,
      'line',
      answer.id
    ])
  })

  it('draws the line between words and steps sent as one row, and keeps it there', () => {
    const both = { ...commands, blocks: [...reply.blocks, ...commands.blocks] }
    const line = [`${both.id} words`, 'line', `${both.id} steps`]
    expect(drawn(disclose([ask, both]))).toEqual([ask.id, ...line])
    expect(drawn(disclose([ask, both, answer]))).toEqual([ask.id, ...line, answer.id])
  })

  it('draws a stopped plain answer’s line under it', () => {
    expect(drawn(disclose([ask, reply], settled('cancellation')))).toEqual([
      ask.id,
      reply.id,
      'line'
    ])
  })

  it('draws the line over a first step that has not folded yet, or that no turn owns', () => {
    const task: NativeChatMessage = {
      ...commands,
      id: 'task',
      blocks: [
        { type: 'background-task', taskId: 't1', kind: 'command', label: 'Build', state: 'working' }
      ]
    }
    const start: NativeChatMessage = {
      ...commands,
      id: 'start',
      role: 'system',
      agentStart: true,
      blocks: [{ type: 'text', text: 'Started a worker' }]
    }
    expect(drawn(disclose([ask, task, reply]))).toEqual([ask.id, 'line', task.id, reply.id])
    // Orca writes the start row itself, so the journal gives it no turn.
    const item = (
      itemId: string,
      body: AgentJournalRenderItem['body'],
      turnScope: AgentJournalRenderItem['turnScope']
    ): AgentJournalRenderItem => ({
      itemId,
      body,
      turnScope,
      revision: 1,
      sequence: 1,
      observedAt: 1_000
    })
    const inTurn = { kind: 'turn', turnItemId: 'turn-1' } as const
    const says = (role: 'user' | 'assistant'): AgentJournalRenderItem['body'] => ({
      kind: 'message',
      role,
      blocks: []
    })
    const turnJournal = {
      items: [
        item(ask.id, says('user'), inTurn),
        item(
          'turn-1',
          {
            kind: 'turn',
            turnId: 'turn-1',
            state: 'running',
            userItemId: ask.id,
            startedAt: 1_000
          },
          inTurn
        ),
        item(start.id, { kind: 'status', text: 'Started a worker' }, { kind: 'thread' }),
        item(reply.id, says('assistant'), inTurn)
      ],
      submissions: [],
      working: true
    }
    expect(drawn(disclose([ask, start, reply], { turnJournal }))).toEqual([
      ask.id,
      'line',
      start.id,
      reply.id
    ])
    // After words, the line goes under them: the start row can't draw it.
    expect(drawn(disclose([ask, reply, start], { turnJournal }))).toEqual([
      ask.id,
      reply.id,
      'line',
      start.id
    ])
  })

  it('keeps the line over a background step that failed, which stays out of the fold', () => {
    const failed: NativeChatMessage = {
      ...commands,
      id: 'failed-task',
      blocks: [
        {
          type: 'background-task',
          taskId: 't2',
          kind: 'command',
          label: 'Build',
          state: 'blocked'
        }
      ]
    }
    const rows = [ask, failed, answer]
    const line = [ask.id, 'line', failed.id, answer.id]
    expect(drawn(disclose(rows))).toEqual(line)
    expect(drawn(disclose(rows, settled('success')))).toEqual(line)
  })

  it('keeps a stopped turn’s line off a card that cannot draw it', () => {
    const saved: NativeChatMessage = {
      ...commands,
      id: 'saved',
      role: 'system',
      blocks: [],
      orcaNotice: 'bot-created'
    }
    expect(drawn(disclose([ask, reply, saved], settled('cancellation')))).toEqual([
      ask.id,
      reply.id,
      'line',
      saved.id
    ])
  })

  it('draws the line where steps folded after words that stay, open or closed', () => {
    const interrupted: NativeChatMessage = {
      ...reply,
      id: 'interrupted',
      role: 'system',
      blocks: [{ type: 'text', text: '[Request interrupted by user]' }]
    }
    const rows = [ask, reply, interrupted]
    expect(drawn(disclose(rows, settled('cancellation')))).toEqual([ask.id, reply.id, 'line'])

    const turns = disclose(rows, settled('cancellation'), (latest) => latest.onToggleTurn(ask.id))
    expect(drawn(turns)).toEqual([ask.id, reply.id, 'line', interrupted.id])
  })
})

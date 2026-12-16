import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it } from 'vitest'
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
  input: Partial<MobileNativeChatTurnDisclosureInput> = {}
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
  return latest!
}

function turnRow(turns: Disclosure) {
  const index = turns.listMessages.findIndex((message) => message.id === ask.id)
  return turns.resolveRow(index, ask)
}

it('hides a bare "Working…" right under the running turn line, which spins in its place', () => {
  const turns = disclose([ask])

  // Kept mounted and empty, so its live region is there when the first step fills it.
  expect(turns.liveLine).toMatchObject({ hidden: true, underTurnBar: true })
  expect(turnRow(turns).turnStatus).not.toBeNull()
  expect(turnRow(turns).turnStatusLive).toBe(true)
})

it('keeps a real step under the running turn line, across its hairline', () => {
  const turns = disclose([ask], { activityText: 'Reading 3 files' })

  expect(turns.liveLine).toMatchObject({
    activityText: 'Reading 3 files',
    underTurnBar: true,
    hidden: false
  })
  expect(turnRow(turns).turnStatusLive).toBeUndefined()
})

it('keeps a thinking line under the running turn line', () => {
  const turns = disclose([ask], { thinking: true })

  expect(turns.liveLine).toMatchObject({ thinking: true, underTurnBar: true, hidden: false })
  expect(turnRow(turns).turnStatusLive).toBeUndefined()
})

it('keeps the live reasoning line under the hairline; its own row draws nothing between them', () => {
  const turns = disclose([ask, reasoning], { thinking: true })

  expect(turns.liveLine?.reasoning?.message.id).toBe(reasoning.id)
  expect(turns.liveLine?.underTurnBar).toBe(true)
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
  expect(stepping.liveLine).toMatchObject({ awaitsAgent: true, underTurnBar: true, hidden: false })
  expect(turnRow(stepping).turnStatusLive).toBeUndefined()
})

it('keeps the bare line when rows lie between it and the turn line', () => {
  const turns = disclose([ask, reply])

  expect(turns.liveLine).toMatchObject({ activityText: null, underTurnBar: false, hidden: false })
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

it.each(['Checking pnpm test results', 'Waiting for 5s', 'Retrying in 3s'])(
  'keeps %s below a live tool run',
  (activityText) => {
    const retry = activityText.startsWith('Retrying')
      ? { kind: 'server_error' as const, retryAt: 6000 }
      : null
    const turns = disclose([ask, reply, commands], { activityText, retry })
    expect(turns.liveLine).toMatchObject({ activityText, hidden: false })
  }
)

it('yields to prompts even with progress below a tool run', () => {
  expect(
    disclose([ask, reply, commands], { activityText: 'Checking files', lineYields: true }).liveLine
  ).toBeNull()
})

it("gives copy and ⋯ only to a settled turn's last words", () => {
  const rows = [ask, reply, commands, answer]
  const meta = (turns: Disclosure) =>
    [reply, answer].map((row) => turns.resolveRow(turns.listMessages.indexOf(row), row).withoutMeta)

  expect(meta(disclose(rows, { isWorking: false }))).toEqual([true, false])
  expect(meta(disclose(rows))).toEqual([true, true])
})

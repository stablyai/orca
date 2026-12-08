import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it } from 'vitest'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { MobileNativeChatBotIdentityContext } from '../../mobile-native-chat-bot-identity'
import { useMobileNativeChatQuietAnswers } from './use-mobile-native-chat-quiet-answers'
import { useMobileNativeChatTranscriptRows } from './use-mobile-native-chat-transcript-rows'

let clock = 0
const say = (id: string, role: NativeChatMessage['role'], text: string): NativeChatMessage => ({
  id,
  role,
  source: 'transcript',
  timestamp: (clock += 1),
  blocks: [{ type: 'text', text }]
})
const run = (id: string, command: string): NativeChatMessage => ({
  id,
  role: 'assistant',
  source: 'transcript',
  timestamp: (clock += 1),
  blocks: [{ type: 'tool-call', name: 'Bash', input: { command }, callId: id, state: 'completed' }]
})

// A bot's working turn that waits quietly between its commands.
const rows = [
  say('ask', 'user', 'Build and test the release.'),
  run('build', 'pnpm build &'),
  say('wait', 'assistant', '\n\nNO_REPLY'),
  run('test', 'pnpm test &')
]
const turnKeys = rows.map(() => 'ask')
const working = () => true

let renderer: ReactTestRenderer | null = null
let result: {
  undrawnRows: ReadonlySet<number>
  trailingRunIndex: number
  runs: string[][]
} | null = null

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
  result = null
})

function Harness() {
  const { undrawnRows } = useMobileNativeChatQuietAnswers({
    enabled: true,
    rows,
    turnKeys,
    inLiveWorkingTurn: working
  })
  const { trailingRunIndex, workRuns } = useMobileNativeChatTranscriptRows({
    enabled: true,
    rows,
    turnKeys,
    receipts: null,
    undrawnRows,
    completedByTurn: {},
    expandedTurnKeys: new Set(),
    liveReasoningId: undefined,
    turnDiffs: new Map()
  })
  result = {
    undrawnRows,
    trailingRunIndex,
    runs: [...workRuns.heads.values()].map((run) => run.map((message) => message.id))
  }
  return null
}

function mount(inBotChat: boolean) {
  const harness = createElement(Harness)
  act(() => {
    renderer = create(
      inBotChat
        ? createElement(
            MobileNativeChatBotIdentityContext.Provider,
            { value: { name: 'Scout', avatar: { kind: 'mascot', id: 'A1' } } },
            harness
          )
        : harness
    )
  })
}

it("leaves out a bot's marker-only answer, so its turn's calls stay one live run", () => {
  mount(true)
  expect([...result!.undrawnRows]).toEqual([2])
  expect(result!.runs).toEqual([['build', 'test']])
  expect(result!.trailingRunIndex).toBe(3)
})

it('draws an agent row as written outside a bot chat', () => {
  mount(false)
  expect(result!.undrawnRows.size).toBe(0)
  // The marker splits the calls, and a lone call is no run.
  expect(result!.runs).toEqual([])
})

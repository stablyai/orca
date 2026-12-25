import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { phoneBotSchema } from '../../../../bots/core/host-bots-operations'
import type { RouteBot } from '../../../../bots/panel/use-route-bot'
import { MobileNativeChatBotIdentityContext } from '../../mobile-native-chat-bot-identity'
import { MobileSessionBotIdentity } from '../../MobileSessionBotIdentity'
import { useMobileNativeChatQuietAnswers } from './use-mobile-native-chat-quiet-answers'
import { useMobileNativeChatTranscriptRows } from './use-mobile-native-chat-transcript-rows'

vi.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) }
}))
vi.mock('../../slack-mirror/MobileSlackMirrorSheet', () => ({ MobileSlackMirrorSheet: () => null }))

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
    turnDiffs: new Map(),
    replyActionIndices: new Set()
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

it("leaves out a bot's marker-only answer in another chat of its workspace", () => {
  const bot = phoneBotSchema.parse({
    id: 'bot-1',
    name: 'Scout',
    folder: 'scout',
    folderWorkspaceId: 'folder-1',
    agent: 'claude',
    paused: false,
    avatar: null,
    chatSessionId: 'home-chat',
    notifications: { needsPermission: false, taskComplete: false, couldNotFinish: false },
    members: [],
    slack: null,
    linear: null,
    github: null,
    google: false
  })
  const routeBot: RouteBot = {
    bot,
    avatar: { kind: 'mascot', id: 'A1' },
    activity: null,
    listStatus: null,
    needsYou: 0,
    applyBot: () => {},
    refresh: () => {},
    reads: 0,
    itemReads: 0,
    hostKey: 'host-1'
  }
  // A topic chat: neither the bot's Home Chat nor a linked thread, so it carries no identity.
  act(() => {
    renderer = create(
      <MobileSessionBotIdentity
        controller={{
          routeBot,
          client: null,
          connState: 'connected',
          activeSessionTab: { type: 'agent-session', sessionId: 'topic-chat' }
        }}
      >
        <Harness />
      </MobileSessionBotIdentity>
    )
  })
  expect([...result!.undrawnRows]).toEqual([2])
})

it('draws an agent row as written outside a bot chat', () => {
  mount(false)
  expect(result!.undrawnRows.size).toBe(0)
  // The marker splits the calls, and a lone call is no run.
  expect(result!.runs).toEqual([])
})

import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentSessionPromptSuggestion } from '../../../../../src/shared/agent-session/agent-session-wire'
import { AGENT_SESSION_PROMPT_SUGGESTIONS_RUNTIME_CAPABILITY } from '../../../../../src/shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { recordRuntimeStatusProbe } from '../../../transport/connection/runtime-status-probe'
import { createFakeRpcClient } from '../../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { useMobileStructuredAgentState } from './use-mobile-structured-agent-state'

vi.mock('@react-native-async-storage/async-storage', async () => {
  const { createInMemoryAsyncStorage } =
    await import('../../../test-support/in-memory-async-storage')
  return { default: createInMemoryAsyncStorage() }
})

const EPOCH = 'epoch-1'
const cursor = { epoch: EPOCH, sequence: 1 }
// The frames a host sends a reader that asked: an opening frame, then its suggestion restated apart.
const snapshot = {
  type: 'snapshot',
  sessionId: 'session-1',
  fence: 1,
  page: {
    sessionId: 'session-1',
    epoch: EPOCH,
    fence: 1,
    direction: 'tail',
    items: [],
    removedItemIds: [],
    submissions: [],
    window: { oldest: null, newest: null, nextCursor: { epoch: EPOCH, sequence: 0 } },
    liveCursor: cursor,
    hasOlder: false,
    hasNewer: false,
    latestTurn: null
  }
}
const batch = (promptSuggestion?: AgentSessionPromptSuggestion | null) => ({
  type: 'batch',
  sessionId: 'session-1',
  fence: 1,
  batch: { cursor, items: [], removedItemIds: [], submissions: [] },
  ...(promptSuggestion !== undefined ? { promptSuggestion } : {})
})
const SUGGESTION = { id: 's1', text: 'run the tests next' }

let renderer: ReactTestRenderer | null = null
let read: ReturnType<typeof useMobileStructuredAgentState> | null = null

function Reader(props: Parameters<typeof useMobileStructuredAgentState>[0]) {
  read = useMobileStructuredAgentState(props)
  return null
}

async function mount(capabilities: string[], showsPromptSuggestions: boolean) {
  const client = createFakeRpcClient()
  recordRuntimeStatusProbe(client, { capabilities })
  const props = {
    client,
    sessionId: 'session-1',
    sessionKey: 'chat-1',
    enabled: true,
    connected: true
  }
  await act(async () => {
    renderer = create(createElement(Reader, { ...props, showsPromptSuggestions }))
  })
  await vi.waitFor(() => expect(client.requests[0]?.method).toBe('agentSession.hold'))
  client.requests[0]!.resolve({ id: 'hold', ok: true, result: {} })
  const opened = () => client.streams.filter((stream) => stream.method === 'agentSession.subscribe')
  await vi.waitFor(() => expect(opened()).toHaveLength(1))
  // Past the read's coalescing window, so the frames have been applied.
  const push = (frames: unknown[]) =>
    act(async () => {
      frames.forEach((frame) => opened().at(-1)!.emit(frame))
      await vi.advanceTimersByTimeAsync(50)
    })
  const asked = () => {
    const params: unknown = opened()[0]!.params
    return params && typeof params === 'object' && 'capabilities' in params
      ? params.capabilities
      : undefined
  }
  return { opened, push, asked }
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(async () => {
  await act(async () => renderer?.unmount())
  renderer = null
  vi.useRealTimers()
})

it('asks the host for suggestions only while shown, and only where it advertises them', async () => {
  const asks = async (capabilities: string[], shown: boolean) => {
    const { asked } = await mount(capabilities, shown)
    await act(async () => renderer?.unmount())
    return asked()
  }
  const supported = [AGENT_SESSION_PROMPT_SUGGESTIONS_RUNTIME_CAPABILITY]
  expect(await asks(supported, true)).toEqual({ promptSuggestions: 1 })
  expect(await asks(supported, false)).toBeUndefined()
  // An older host's strict params would refuse the key.
  expect(await asks([], true)).toBeUndefined()
})

it('offers only a suggestion the current stream heard, never one retained across a reconnect', async () => {
  const { opened, push } = await mount([AGENT_SESSION_PROMPT_SUGGESTIONS_RUNTIME_CAPABILITY], true)
  await push([snapshot, batch(null), batch(SUGGESTION)])
  const offer = read!.promptSuggestion!
  expect([offer.scope, offer.id, offer.text]).toEqual(['chat-1', 's1', 'run the tests next'])

  // A turn opened: the clear withdraws it, and a tap on the offer still drawn is refused.
  await push([batch(null)])
  expect(read!.promptSuggestion).toBeNull()
  expect(offer.isCurrent()).toBe(false)
  await push([batch(SUGGESTION)])

  // The stream ended; the resumed one's opening frame doesn't restate it, so nothing shows until it does.
  await push([{ type: 'end' }])
  expect(read!.promptSuggestion).toBeNull()
  await vi.waitFor(() => expect(opened()).toHaveLength(2))
  await push([batch()])
  expect(read!.promptSuggestion).toBeNull()
  await push([batch(SUGGESTION)])
  expect(read!.promptSuggestion?.id).toBe('s1')
})

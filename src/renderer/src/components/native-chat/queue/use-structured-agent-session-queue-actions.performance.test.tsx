// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import {
  clearRuntimeCompatibilityCache,
  runtimeCompatibilityChecks
} from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import {
  AGENT_SESSION_QUEUE_BATCH_LIVE_RUNTIME_CAPABILITY,
  AGENT_SESSION_QUEUE_BATCH_RUNTIME_CAPABILITY,
  AGENT_SESSION_QUEUED_MESSAGES_RUNTIME_CAPABILITY
} from '../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import type { AgentSessionQueuedMessage } from '../../../../../shared/agent-session/requests/agent-session-queued-message-wire'
import { RUNTIME_PROTOCOL_VERSION } from '../../../../../shared/remote-runtime/protocol/protocol-version'
import type { RuntimeCapability } from '../../../../../shared/remote-runtime/protocol/protocol-version'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { useStructuredAgentSessionQueuedMessages } from './use-structured-agent-session-queued-messages'

const ENVIRONMENT_ID = 'paired-host'
const TARGET = { kind: 'environment', environmentId: ENVIRONMENT_ID } as const
const HOSTS: Record<'preBatch' | 'batchOnly' | 'live', RuntimeCapability[]> = {
  preBatch: [AGENT_SESSION_QUEUED_MESSAGES_RUNTIME_CAPABILITY],
  batchOnly: [
    AGENT_SESSION_QUEUED_MESSAGES_RUNTIME_CAPABILITY,
    AGENT_SESSION_QUEUE_BATCH_RUNTIME_CAPABILITY
  ],
  live: [
    AGENT_SESSION_QUEUED_MESSAGES_RUNTIME_CAPABILITY,
    AGENT_SESSION_QUEUE_BATCH_RUNTIME_CAPABILITY,
    AGENT_SESSION_QUEUE_BATCH_LIVE_RUNTIME_CAPABILITY
  ]
}

let capabilities: RuntimeCapability[] = []
let statusReads = 0
Object.assign(window, {
  api: {
    runtimeEnvironments: {
      call: async ({ method }: { method: string }) => {
        if (method !== 'status.get') {
          throw new Error(`unexpected ${method}`)
        }
        statusReads += 1
        const result: RuntimeStatus = {
          runtimeId: 'runtime-1',
          rendererGraphEpoch: 1,
          graphStatus: 'ready',
          authoritativeWindowId: 1,
          liveTabCount: 1,
          liveLeafCount: 1,
          protocolVersion: RUNTIME_PROTOCOL_VERSION,
          minCompatibleMobileVersion: RUNTIME_PROTOCOL_VERSION,
          capabilities
        }
        return { id: 'status.get', ok: true, result, _meta: { runtimeId: 'runtime-1' } }
      }
    }
  }
})

const queued: AgentSessionQueuedMessage[] = [0, 1].map((position) => ({
  messageId: `queued-${position}`,
  position,
  state: 'waiting',
  batchRevision: 'rev-1',
  body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'note' }] }
}))

type Args = Parameters<typeof useStructuredAgentSessionQueuedMessages>[0]
const dropped: Args['editTransport']['write'] = async () => ({ kind: 'dropped' })
const args = (queuedMessages: AgentSessionQueuedMessage[]): Args => ({
  enabled: true,
  batchCurrent: true,
  queuedMessages,
  queuePause: null,
  submissions: [],
  hasPendingPrompt: false,
  isWorking: true,
  sendsWait: true,
  turnId: 'turn-1',
  steerInterrupts: false,
  stopping: false,
  transcriptShown: true,
  composerScopeKey: undefined,
  editTransport: { target: TARGET, sessionId: 'session', capable: false, write: dropped },
  admit: () => null,
  capturePresentation: () => () => true,
  mutate: async () => null
})

async function settle(): Promise<void> {
  for (let tick = 0; tick < 6; tick += 1) {
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
  }
}

function regainContact(): void {
  const ready = !useAppStore.getState().wslHostStatuses?.[ENVIRONMENT_ID]
  useAppStore.setState({
    wslHostStatuses: ready
      ? {
          [ENVIRONMENT_ID]: {
            environmentId: ENVIRONMENT_ID,
            distro: 'Ubuntu',
            state: 'ready',
            detail: null
          }
        }
      : {}
  })
}

type Cache = 'fresh' | 'cold' | 'expired'

async function prepare(host: keyof typeof HOSTS, cache: Cache): Promise<void> {
  clearRuntimeCompatibilityCache()
  useAppStore.setState({ wslHostStatuses: {} })
  capabilities = HOSTS[host]
  if (cache !== 'cold') {
    // A warm cache as an open chat leaves it, then optionally aged past its TTL.
    const seed = renderHook(() =>
      useStructuredAgentSessionHostCapabilityState(
        TARGET,
        AGENT_SESSION_QUEUED_MESSAGES_RUNTIME_CAPABILITY
      )
    )
    await settle()
    seed.unmount()
    if (cache === 'expired') {
      runtimeCompatibilityChecks.get(ENVIRONMENT_ID)!.statusCheckedAt = 0
    }
  }
  statusReads = 0
}

/** Status reads for admission, a 2→1→2 crossing and a contact regain across `owners` chats. */
async function countReads(
  owners: number,
  mount: () => { rerender: (messages: AgentSessionQueuedMessage[]) => void }
): Promise<number[]> {
  const views = Array.from({ length: owners }, mount)
  await settle()
  const admission = statusReads
  for (const view of views) {
    view.rerender(queued.slice(0, 1))
  }
  await settle()
  for (const view of views) {
    view.rerender(queued)
  }
  await settle()
  const crossing = statusReads - admission
  regainContact()
  await settle()
  const regain = statusReads - admission - crossing
  cleanup()
  return [admission, crossing, regain]
}

// What a chat asked before Send all could join a running turn: the batch capability alone.
const baseline = () => {
  const view = renderHook(
    ({ messages }) =>
      useStructuredAgentSessionHostCapabilityState(
        messages.length >= 2 ? TARGET : null,
        AGENT_SESSION_QUEUE_BATCH_RUNTIME_CAPABILITY
      ),
    { initialProps: { messages: queued } }
  )
  return { rerender: (messages: AgentSessionQueuedMessage[]) => view.rerender({ messages }) }
}
const queue = () => {
  const view = renderHook(useStructuredAgentSessionQueuedMessages, { initialProps: args(queued) })
  return { rerender: (messages: AgentSessionQueuedMessage[]) => view.rerender(args(messages)) }
}

afterEach(() => {
  cleanup()
  clearRuntimeCompatibilityCache()
})

// Guards #70758: the live capability must not add status.get calls to hosts without live Send all.
it('adds no status reads beyond the batch capability read for older hosts, at 10 and 100 chats', async () => {
  for (const owners of [10, 100]) {
    for (const host of ['preBatch', 'batchOnly'] as const) {
      for (const cache of ['fresh', 'cold', 'expired'] as const) {
        await prepare(host, cache)
        const before = await countReads(owners, baseline)
        await prepare(host, cache)
        expect([owners, host, cache, ...(await countReads(owners, queue))]).toEqual([
          owners,
          host,
          cache,
          ...before
        ])
      }
    }
    await prepare('batchOnly', 'fresh')
    expect(await countReads(owners, queue)).toEqual([0, 0, 0])
  }
})

it('picks up live Send all once the chat reconnects to a host that has it', async () => {
  await prepare('batchOnly', 'fresh')
  const view = renderHook(useStructuredAgentSessionQueuedMessages, { initialProps: args(queued) })
  await settle()
  expect(view.result.current.sendAll?.block).toBe('working')
  capabilities = HOSTS.live
  clearRuntimeCompatibilityCache(ENVIRONMENT_ID)
  regainContact()
  await settle()
  expect(view.result.current.sendAll).toBeDefined()
  expect(view.result.current.sendAll?.block).toBeUndefined()
})

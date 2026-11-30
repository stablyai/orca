import { expect, it } from 'vitest'
import type { AgentSessionProviderHandleLink } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { StructuredAgentSessionAcquireInput } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { StructuredAgentSessionEventSink } from '../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import type { StructuredAgentSessionHistoryJournal } from '../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-journal-views'
import {
  decodePiHistoryResumeState,
  encodePiHistoryResumeState
} from './history/rpc-history-journal-view'
import type { PiSessionEntry } from './history/rpc-history-import'
import type { PiRpcResolvedLaunch } from './launch/rpc-launch-resolution'
import type { PiRpcConnection, PiRpcSessionDeps } from './rpc-session'
import { PiRpcSessionStartup } from './rpc-session-startup'

const FILE = '/sessions/pi.jsonl'
const EPOCH = 'epoch-1'
const PROCESS = 'proc-gen-1'

function testDouble<T>(partial: Record<string, unknown>): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double supplies only the members exercised by PiRpcSessionStartup and catchUpPiSession
  return partial as T
}

const entry = (id: string, parentId: string | null, role: 'user' | 'assistant', text: string) =>
  ({
    id,
    parentId,
    type: 'message',
    timestamp: '2026-11-30T00:00:00.000Z',
    message: {
      role,
      content: role === 'user' ? text : [{ type: 'text', text }],
      timestamp: 1000
    }
  }) satisfies PiSessionEntry

function createJournalSink(initialSequence: number) {
  let sequence = initialSequence
  const committed: unknown[] = []
  const cursor = () => ({ epoch: EPOCH, sequence })
  const reads = {
    cursor: async () => cursor(),
    physicalCursor: async () => cursor(),
    hasItems: async () => sequence > 0,
    input: async () => ({ submissions: [], latestReceiptSequence: 0 }),
    visitItems: async () => {},
    historyItems: async () => []
  }
  const history = testDouble<StructuredAgentSessionHistoryJournal>({
    cursor,
    readInOrder: async <T>(fn: (r: typeof reads) => Promise<T>) => await fn(reads),
    reads
  })

  const sink = testDouble<StructuredAgentSessionEventSink>({
    written: async () => ({ ok: true as const }),
    journalHistory: () => history,
    tryAppendTransition: (input: {
      beforeRun?: () => boolean
      onResolved?: (outcomes: readonly { kind: 'committed'; wrote: boolean }[]) => void
      steps: readonly { resolution?: { mutations?: readonly unknown[] } }[]
    }) => {
      if (input.beforeRun && !input.beforeRun()) {
        return { accepted: true as const }
      }
      const mutations = input.steps.flatMap((step) => step.resolution?.mutations ?? [])
      committed.push(...mutations)
      sequence += mutations.length
      input.onResolved?.([{ kind: 'committed', wrote: mutations.length > 0 }])
      return { accepted: true as const }
    }
  })

  return { sink, committed }
}

function createStartup(
  sink: StructuredAgentSessionEventSink,
  onRequest: (command: string, params: Record<string, unknown>) => Promise<unknown>
) {
  const input = testDouble<StructuredAgentSessionAcquireInput>({
    identity: { sessionId: 'chat-1' },
    fence: 1,
    events: sink
  })
  const connection = testDouble<PiRpcConnection>({
    closed: false,
    request: onRequest
  })
  const deps: PiRpcSessionDeps = {
    logger: { warn: () => {}, error: () => {} },
    onLifecycle: () => {},
    onSettled: () => {}
  }
  const never = new Promise<never>(() => {})
  return new PiRpcSessionStartup(
    input,
    connection,
    deps,
    false,
    () => {},
    () => undefined,
    never,
    () => () => false
  )
}

function launchWith(
  previous: AgentSessionProviderHandleLink | null,
  sessionFile?: string
): PiRpcResolvedLaunch {
  return {
    command: 'pi',
    cwd: '/repo',
    env: {},
    fullAccess: true,
    previous,
    ...(sessionFile ? { sessionFile, lineage: [sessionFile] } : {})
  }
}

it('retries history catch-up on reattach when initial import failed instead of skipping missing entries', async () => {
  const { sink, committed } = createJournalSink(2)
  const cursorA = encodePiHistoryResumeState({
    claim: { entry: 'a1', epoch: EPOCH, sequence: 2 },
    reconciledProcess: null
  })
  const initialPrevious: AgentSessionProviderHandleLink = {
    linkId: 'link-0',
    handle: { transport: 'jsonl-rpc', agent: 'pi', nativeId: FILE, resumeCursor: cursorA },
    origin: 'resumed',
    mintedAtFence: 0,
    observedAt: 100
  }

  let failEntries = true
  let entriesCalls = 0
  const terminalEntries = [
    entry('a1', null, 'assistant', 'Earlier in Orca'),
    entry('u2', 'a1', 'user', 'Continued in Pi terminal'),
    entry('a2', 'u2', 'assistant', 'Terminal reply')
  ]
  const request = async (command: string) => {
    if (command === 'get_state') {
      return {
        sessionFile: FILE,
        model: { provider: 'openai', id: 'gpt-6.2-sol' },
        isStreaming: false,
        isCompacting: false
      }
    }
    if (command === 'get_entries') {
      entriesCalls++
      if (failEntries) {
        throw new Error('transient get_entries timeout')
      }
      return { leafId: 'a2', entries: terminalEntries }
    }
    throw new Error(`unexpected command ${command}`)
  }

  // 1. Initial open under daemon: optional history catch-up fails -> cursor A kept without proof.
  const first = createStartup(sink, request)
  const firstOpen = await first.run(
    launchWith(initialPrevious, FILE),
    new AbortController().signal,
    { relayed: { reattached: false }, processGeneration: PROCESS }
  )
  expect(entriesCalls).toBe(1)
  expect(first.historyAnchor).toBeUndefined()
  expect(decodePiHistoryResumeState(firstOpen.link?.handle.resumeCursor)).toEqual({
    claim: { entry: 'a1', epoch: EPOCH, sequence: 2 },
    reconciledProcess: null
  })
  expect(committed).toHaveLength(0)

  // 2. Quit & reattach to the same kept process: catch-up MUST still run and import terminal entries.
  failEntries = false
  const reattached = createStartup(sink, request)
  const secondOpen = await reattached.run(
    launchWith(firstOpen.link ?? null, FILE),
    new AbortController().signal,
    { relayed: { reattached: true }, processGeneration: PROCESS }
  )
  expect(entriesCalls).toBe(2)
  const importedJson = JSON.stringify(committed)
  expect(importedJson).toContain('Continued in Pi terminal')
  expect(importedJson).toContain('Terminal reply')
  expect(reattached.historyAnchor).toEqual({ entry: 'a2', process: PROCESS })
  expect(decodePiHistoryResumeState(secondOpen.link?.handle.resumeCursor)).toEqual({
    claim: { entry: 'a2', epoch: EPOCH, sequence: 2 + committed.length },
    reconciledProcess: PROCESS
  })

  // 3. Subsequent reattach to the same proven process skips catch-up and keeps historyAnchor current.
  const third = createStartup(sink, request)
  await third.run(launchWith(secondOpen.link ?? null, FILE), new AbortController().signal, {
    relayed: { reattached: true },
    processGeneration: PROCESS
  })
  expect(entriesCalls).toBe(2)
  expect(third.historyAnchor).toEqual({ entry: 'a2', process: PROCESS })
})

it('keeps history capture armed when a brand-new relayed chat reattaches before its first claim', async () => {
  const { sink } = createJournalSink(0)
  let entriesCalls = 0
  const request = async (command: string) => {
    if (command === 'get_state') {
      return {
        sessionFile: FILE,
        model: { provider: 'openai', id: 'gpt-6.2-sol' },
        isStreaming: false,
        isCompacting: false
      }
    }
    if (command === 'get_entries') {
      entriesCalls++
      return { leafId: null, entries: [] }
    }
    throw new Error(`unexpected command ${command}`)
  }

  const fresh = createStartup(sink, request)
  const firstOpen = await fresh.run(launchWith(null), new AbortController().signal, {
    relayed: { reattached: false },
    processGeneration: PROCESS
  })
  expect(entriesCalls).toBe(1)
  expect(fresh.historyAnchor).toEqual({ entry: null, process: PROCESS })
  expect(decodePiHistoryResumeState(firstOpen.link?.handle.resumeCursor)).toEqual({
    claim: null,
    reconciledProcess: PROCESS
  })

  const reattached = createStartup(sink, request)
  await reattached.run(launchWith(firstOpen.link ?? null, FILE), new AbortController().signal, {
    relayed: { reattached: true },
    processGeneration: PROCESS
  })
  expect(entriesCalls).toBe(1)
  expect(reattached.historyAnchor).toEqual({ entry: null, process: PROCESS })
})

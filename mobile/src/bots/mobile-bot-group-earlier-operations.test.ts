import { createElement, useCallback, useEffect } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createBotGroupJournalIndexer } from '../../../src/shared/bots/bot-group'
import type { AgentJournalSubmission } from '../../../src/shared/agent-session/journal/agent-session-journal-types'
import {
  createFakeRpcClient,
  rpcSuccess
} from '../mobile-web-shell/test-support/bridge-host-test-fakes'
import {
  useMobileOlderPageLoader,
  type OlderPagePhase,
  type OlderPageReader,
  type OlderPageStep
} from '../session/native-chat/transcript/ingestion/use-mobile-older-page-loader'
import {
  botGroupPagingRequest,
  createMobileBotGroupPagingRetry,
  loadEarlierMobileBotGroupOperation
} from './mobile-bot-group-earlier-operations'

let renderer: ReactTestRenderer | undefined
beforeEach(() => {
  vi.useFakeTimers({ now: 1_700_000_000_000 })
})
afterEach(async () => {
  try {
    await act(async () => renderer?.unmount())
  } finally {
    renderer = undefined
    vi.useRealTimers()
  }
})

const olderRequest = {
  sessionId: 'session',
  missingKey: 'owner-message',
  beforeSequence: 10,
  epoch: 'epoch',
  enabled: true
}

async function mountPaging(reader: OlderPageReader, admitted = true) {
  const client = createFakeRpcClient()
  const retry = createMobileBotGroupPagingRetry()
  let loader: ReturnType<typeof useMobileOlderPageLoader>
  function Probe({ visible }: { visible: boolean }) {
    loader = useMobileOlderPageLoader()
    const { load, phase, generation: olderPagesGeneration } = loader
    const loadEarlier = useCallback(() => load(reader), [load])
    const enabled = visible && phase !== 'unavailable'
    useEffect(
      () =>
        loadEarlierMobileBotGroupOperation({
          ...olderRequest,
          client,
          retry,
          admitted,
          enabled,
          phase,
          olderPagesGeneration,
          loadEarlier
        }),
      [loadEarlier, phase, olderPagesGeneration, enabled]
    )
    return null
  }
  await act(async () => {
    renderer = create(createElement(Probe, { visible: true }))
  })
  return {
    client,
    current: () => loader,
    setVisible: (visible: boolean) =>
      act(async () => renderer?.update(createElement(Probe, { visible }))),
    supersede: () => act(async () => loader.supersede())
  }
}

it('retries a superseded page while keeping the same cursor and missing operation', async () => {
  const oldPage = Promise.withResolvers<OlderPageStep>()
  const newPage = Promise.withResolvers<OlderPageStep>()
  const reader = vi
    .fn<OlderPageReader>()
    .mockReturnValueOnce(oldPage.promise)
    .mockReturnValueOnce(newPage.promise)
  const paging = await mountPaging(reader)
  expect(paging.current().phase).toBe('loading')
  await paging.supersede()
  expect(reader).toHaveBeenCalledTimes(2)
  expect(paging.current().generation).toBe(1)
  await act(async () => oldPage.resolve('failed'))
  expect(paging.current().phase).toBe('loading')
  await act(async () => newPage.resolve('end'))
  expect(paging.current().phase).toBe('idle')
  expect(reader).toHaveBeenCalledTimes(2)
})

it.each(['failed', 'unavailable'] as const)(
  'resumes after invalidating a %s page',
  async (phase) => {
    const reader = vi
      .fn<OlderPageReader>()
      .mockResolvedValueOnce(phase)
      .mockResolvedValueOnce('end')
    const paging = await mountPaging(reader)
    expect(paging.current().phase).toBe(phase)
    await paging.supersede()
    expect(reader).toHaveBeenCalledTimes(2)
    expect(paging.current().phase).toBe('idle')
    expect(paging.current().generation).toBe(1)
    await paging.supersede()
    expect(paging.current().generation).toBe(1)
    expect(reader).toHaveBeenCalledTimes(2)
  }
)

it.each([
  ['admitted', mountPaging],
  ['legacy', startLegacyPaging]
] as const)(
  'stops %s paging when an ordinary page settles without advancing the cursor',
  async (_kind, mount) => {
    const page = Promise.withResolvers<OlderPageStep>()
    const reader = vi.fn<OlderPageReader>().mockReturnValue(page.promise)
    const paging = await mount(reader)
    expect(paging.current().phase).toBe('loading')
    await act(async () => page.resolve('end'))
    expect(paging.current().phase).toBe('idle')
    expect(paging.current().generation).toBe(0)
    expect(reader).toHaveBeenCalledTimes(1)
  }
)

it('classifies owner operations as queued, admitted, indexed, unindexed, or refused', () => {
  const submission: AgentJournalSubmission = {
    clientMessageId: 'send',
    queuedMessageId: 'owner-message',
    dispatchState: 'accepted',
    fence: 1,
    payloadFingerprint: '',
    providerItemId: null,
    reason: null,
    submittedAt: 100,
    resolvedAt: 200
  }
  const ids = ['owner-message', 'unindexed', 'indexed', 'queued', 'pending', 'refused']
  const journal = createBotGroupJournalIndexer()(
    {
      submissions: [
        submission,
        {
          ...submission,
          clientMessageId: 'indexed-send',
          queuedMessageId: 'indexed',
          answeredInTurn: { via: 'steer', turnItemId: 'turn' }
        },
        {
          ...submission,
          clientMessageId: 'pending-send',
          queuedMessageId: 'pending',
          dispatchState: 'pending'
        },
        {
          ...submission,
          clientMessageId: 'refused-send',
          queuedMessageId: 'refused',
          dispatchState: 'rejected'
        }
      ],
      items: [
        {
          itemId: 'turn',
          revision: 1,
          sequence: 6,
          observedAt: 200,
          body: { kind: 'turn', turnId: 'turn', state: 'running', startedAt: 200 }
        }
      ]
    },
    ids
  )
  expect(
    botGroupPagingRequest(ids, journal, (id) => id === 'owner-message' || id === 'queued')
  ).toEqual({
    admitted: false,
    missingKey: 'unindexed'
  })
  expect(botGroupPagingRequest(ids, journal, (id) => id === 'queued')).toEqual({
    admitted: true,
    missingKey: 'owner-message\nunindexed'
  })
})

function runEarlierPaging(phase: OlderPagePhase = 'idle', admitted = false) {
  const client = createFakeRpcClient()
  const loadEarlier = vi.fn()
  const args = {
    ...olderRequest,
    admitted,
    client,
    phase,
    olderPagesGeneration: 0,
    retry: createMobileBotGroupPagingRetry(),
    loadEarlier
  }
  const cancel = loadEarlierMobileBotGroupOperation(args)
  return { client, loadEarlier, cancel }
}

it('retries indexed lookup with backoff and reads after the third retry succeeds', async () => {
  const { client, loadEarlier } = runEarlierPaging()
  expect(client.requests[0].args.slice(0, 2)).toEqual([
    'agentSession.earlierOperations',
    { sessionId: 'session', operationIds: ['owner-message'], beforeSequence: 10, epoch: 'epoch' }
  ])
  for (const [index, delay] of [500, 1_000, 2_000].entries()) {
    client.requests[index].reject(new Error('connection lost'))
    await vi.advanceTimersByTimeAsync(delay - 1)
    expect(client.requests).toHaveLength(index + 1)
    await vi.advanceTimersByTimeAsync(1)
    expect(client.requests).toHaveLength(index + 2)
  }
  client.requests[3].resolve(rpcSuccess('found', { earliestSequence: 6 }))
  await vi.advanceTimersByTimeAsync(0)
  expect(loadEarlier).toHaveBeenCalledTimes(1)
})

it('stops indexed lookup after three failed retries', async () => {
  const { client, loadEarlier } = runEarlierPaging()
  for (const [index, delay] of [500, 1_000, 2_000, 4_000].entries()) {
    client.requests[index].reject(new Error('connection lost'))
    await vi.advanceTimersByTimeAsync(delay)
  }
  expect(client.requests).toHaveLength(4)
  expect(loadEarlier).not.toHaveBeenCalled()
})

it('cancels a pending retry and discards a reply that arrives after cleanup', async () => {
  const waiting = runEarlierPaging()
  waiting.client.requests[0].reject(new Error('connection lost'))
  await vi.advanceTimersByTimeAsync(0)
  waiting.cancel?.()
  const pending = runEarlierPaging()
  pending.cancel?.()
  pending.client.requests[0].resolve(rpcSuccess('stale', { earliestSequence: 6 }))
  await vi.advanceTimersByTimeAsync(4_000)
  expect(waiting.client.requests).toHaveLength(1)
  expect(pending.loadEarlier).not.toHaveBeenCalled()
})

const unsupportedLookup = {
  id: 'lookup',
  ok: false,
  error: { code: 'method_not_found', message: 'Unsupported' }
} as const

async function startLegacyPaging(reader: OlderPageReader) {
  const paging = await mountPaging(reader, false)
  await act(async () => paging.client.requests[0].resolve(unsupportedLookup))
  return paging
}

it('caps legacy paging at three reads even when active reads are superseded', async () => {
  const page = Promise.withResolvers<OlderPageStep>()
  const reader = vi.fn<OlderPageReader>().mockReturnValue(page.promise)
  const paging = await startLegacyPaging(reader)
  expect(reader).toHaveBeenCalledTimes(1)
  await paging.supersede()
  await paging.supersede()
  expect(reader).toHaveBeenCalledTimes(3)
  await paging.supersede()
  await act(async () => page.resolve('end'))
  expect(reader).toHaveBeenCalledTimes(3)
  expect(paging.client.requests).toHaveLength(1)
})

it('preserves the legacy read limit across unavailable pages until the room is hidden', async () => {
  const reader = vi.fn<OlderPageReader>().mockResolvedValue('unavailable')
  const paging = await startLegacyPaging(reader)
  const { requests } = paging.client
  expect(paging.current().phase).toBe('unavailable')
  for (let invalidation = 0; invalidation < 3; invalidation += 1) {
    const answered = requests.length
    await paging.supersede()
    await act(async () => {
      for (const request of requests.slice(answered)) {
        request.resolve(unsupportedLookup)
      }
    })
  }
  expect(reader).toHaveBeenCalledTimes(3)
  expect(requests).toHaveLength(1)
  expect(paging.current().phase).toBe('idle')

  await paging.setVisible(false)
  expect(requests).toHaveLength(1)
  await paging.setVisible(true)
  expect(requests).toHaveLength(2)
  await act(async () => requests[1].resolve(unsupportedLookup))
  expect(reader).toHaveBeenCalledTimes(4)
  expect(paging.current().phase).toBe('unavailable')
})

it('retries batched history failures three times before stopping', async () => {
  const reader = vi.fn<OlderPageReader>().mockResolvedValue('failed')
  const paging = await mountPaging(reader)
  expect(paging.current().phase).toBe('failed')
  for (const [index, delay] of [500, 1_000, 2_000].entries()) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(delay)
    })
    expect(reader).toHaveBeenCalledTimes(index + 2)
    expect(paging.current().phase).toBe('failed')
  }
  await act(async () => {
    await vi.advanceTimersByTimeAsync(4_000)
  })
  expect(reader).toHaveBeenCalledTimes(4)
})

it.each(['loading', 'unavailable'] as const)(
  'blocks new operations while history is %s',
  (phase) => {
    const { client, loadEarlier, cancel } = runEarlierPaging(phase, true)
    expect(cancel).toBeUndefined()
    expect(loadEarlier).not.toHaveBeenCalled()
    expect(client.requests).toEqual([])
  }
)

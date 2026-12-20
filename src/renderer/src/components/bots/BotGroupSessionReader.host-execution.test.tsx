// @vitest-environment happy-dom
import { act, cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  AgentSessionStatusEvent,
  AgentSessionStatusSummary
} from '../../../../shared/agent-session/agent-session-wire'
import type { AgentSessionModelCatalogResult } from '../../../../shared/agent-session/agent-session-model-catalog-wire'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'

const mocks = vi.hoisted(() => ({
  call: vi.fn(),
  subscribe: vi.fn(),
  subscribeStatus: vi.fn()
}))

vi.mock('@/runtime/native-chat/requests/structured-agent-session-call', () => ({
  callStructuredAgentSession: mocks.call
}))

vi.mock('@/runtime/native-chat/requests/structured-agent-session-subscriptions', () => ({
  subscribeStructuredAgentSession: mocks.subscribe,
  subscribeStructuredAgentSessionStatus: mocks.subscribeStatus,
  subscribeStructuredAgentSessionTurnCompletions: vi.fn(async () => ({ unsubscribe: () => {} }))
}))

vi.mock('@/attention/agent-subject-read-actions', () => ({
  notifyStructuredAttentionView: vi.fn(),
  sameStructuredReadTarget: () => false
}))

import { BotGroupSessionReader, type BotGroupSession } from './BotGroupSessionReader'
import { resetStructuredAgentSessionReadOwnersForTests } from '../native-chat/session/structured/read/structured-agent-session-read-owner-registry'
import { resetStructuredAgentSessionStatusFeedsForTests } from '@/runtime/native-chat/status/structured-agent-session-status-feed'

const TARGET: RuntimeClientTarget = { kind: 'local' }

function statusSummary(
  sessionId: string,
  overrides: Partial<
    Pick<AgentSessionStatusSummary, 'agent' | 'hostExecutionOwned' | 'hostExecutionPhase'>
  > = {}
): AgentSessionStatusSummary {
  return {
    sessionId,
    workspaceId: 'folder:bot-group-1',
    agent: 'claude',
    status: null,
    latestPrompt: '',
    updatedAt: 1,
    ...overrides
  }
}

function installHost(
  sessionId: string,
  catalogHandler: (params: { agent: string; sessionId: string }) => AgentSessionModelCatalogResult
) {
  let emitStatus: ((event: AgentSessionStatusEvent) => void) | null = null
  const catalogCalls: { agent: string; sessionId: string }[] = []

  mocks.subscribeStatus.mockImplementation(
    async (_target: RuntimeClientTarget, onEvent: (event: AgentSessionStatusEvent) => void) => {
      emitStatus = onEvent
      return { unsubscribe: () => {} }
    }
  )

  mocks.subscribe.mockImplementation(async () => ({ unsubscribe: () => {} }))

  mocks.call.mockImplementation(
    async (_target: RuntimeClientTarget, method: string, params: unknown) => {
      if (method === 'agentSession.history') {
        return {
          ok: true,
          page: {
            sessionId,
            epoch: 'epoch-1',
            fence: 1,
            direction: 'tail',
            items: [],
            removedItemIds: [],
            submissions: [],
            window: { oldest: null, newest: null, nextCursor: { epoch: 'epoch-1', sequence: 0 } },
            liveCursor: { epoch: 'epoch-1', sequence: 0 },
            hasOlder: false,
            hasNewer: false,
            latestTurn: null,
            working: false
          }
        }
      }
      if (method === 'agentSession.options') {
        return {
          options: {},
          capabilities: {
            optionCatalog: {
              model: {
                kind: 'enum',
                choices: [{ value: 'claude-sonnet-4-5', label: 'Claude Sonnet 4.5' }]
              }
            }
          }
        }
      }
      if (method === 'agentSession.modelCatalog') {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow test mock for agentSession.modelCatalog params.
        const typed = params as { agent: string; sessionId: string }
        catalogCalls.push(typed)
        return catalogHandler(typed)
      }
      return {}
    }
  )

  return {
    catalogCalls,
    emitStatus: (event: AgentSessionStatusEvent) => emitStatus?.(event)
  }
}

describe('BotGroupSessionReader host execution state (#72665)', () => {
  beforeEach(() => {
    mocks.call.mockReset()
    mocks.subscribe.mockReset()
    mocks.subscribeStatus.mockReset()
    resetStructuredAgentSessionReadOwnersForTests()
    resetStructuredAgentSessionStatusFeedsForTests()
  })

  afterEach(() => {
    cleanup()
    resetStructuredAgentSessionReadOwnersForTests()
    resetStructuredAgentSessionStatusFeedsForTests()
  })

  it('uses the host execution agent for modelCatalog and reported session.agent', async () => {
    const sessionId = 'bot-group-member-agent-sync'
    const host = installHost(sessionId, () => ({
      origin: 'live-session',
      fetchedAt: 1,
      models: [
        { id: 'claude-sonnet-4-5', label: 'Claude Sonnet 4.5', isDefault: true, efforts: [] },
        { id: 'claude-opus-4-6', label: 'Claude Opus 4.6', isDefault: false, efforts: [] }
      ]
    }))
    let latest: BotGroupSession | null = null

    render(
      <BotGroupSessionReader
        target={TARGET}
        turn={{ sessionId, agent: 'codex', operationIds: [] }}
        visible
        report={(_id, session) => {
          latest = session
        }}
      />
    )

    await waitFor(() => expect(mocks.subscribeStatus).toHaveBeenCalledTimes(1))
    act(() => {
      host.emitStatus({
        type: 'status',
        session: statusSummary(sessionId, {
          agent: 'claude',
          hostExecutionOwned: true,
          hostExecutionPhase: 'ready'
        })
      })
    })

    await waitFor(() => {
      expect(latest?.agent).toBe('claude')
      expect(host.catalogCalls.some((call) => call.agent === 'claude')).toBe(true)
    })
  })

  it('re-queries modelCatalog and clears stale notSignedIn when host execution becomes ready', async () => {
    const sessionId = 'bot-group-member-ready-catalog'
    let isReady = false
    const host = installHost(sessionId, () =>
      isReady
        ? {
            origin: 'live-session',
            fetchedAt: 2,
            models: [
              {
                id: 'claude-sonnet-4-5',
                label: 'Claude Sonnet 4.5',
                isDefault: true,
                efforts: []
              },
              {
                id: 'claude-opus-4-6',
                label: 'Claude Opus 4.6',
                isDefault: false,
                efforts: []
              }
            ]
          }
        : {
            origin: 'unknown',
            unavailable: { reason: 'notSignedIn' }
          }
    )
    const box: { current: BotGroupSession | null } = { current: null }

    render(
      <BotGroupSessionReader
        target={TARGET}
        turn={{ sessionId, agent: 'claude', operationIds: [] }}
        visible
        report={(_id, session) => {
          box.current = session
        }}
      />
    )

    await waitFor(() => expect(host.catalogCalls.length).toBeGreaterThanOrEqual(1))
    const callsBeforeReady = host.catalogCalls.length
    expect(box.current?.unavailable?.reason).toBe('notSignedIn')

    isReady = true
    act(() => {
      host.emitStatus({
        type: 'status',
        session: statusSummary(sessionId, {
          agent: 'claude',
          hostExecutionOwned: true,
          hostExecutionPhase: 'ready'
        })
      })
    })

    await waitFor(() => {
      expect(host.catalogCalls.length).toBeGreaterThan(callsBeforeReady)
      expect(box.current?.unavailable).toBeNull()
      const modelOption = box.current?.optionSnapshot.find((option) => option.id === 'model')
      expect(
        modelOption?.kind.type === 'select' &&
          modelOption.kind.choices.some((choice) => choice.value === 'claude-opus-4-6')
      ).toBe(true)
    })
  })
})

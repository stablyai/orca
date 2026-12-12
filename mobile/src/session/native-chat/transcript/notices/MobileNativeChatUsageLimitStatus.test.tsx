import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentSessionFailureFact } from '../../../../../../src/shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../../../src/shared/agent-session/failures/agent-session-failure-words'
import type { AgentJournalRenderItem } from '../../../../../../src/shared/agent-session/journal/agent-session-journal-types'
import { AGENT_SESSION_PHONE_USAGE_LIMIT_CONTINUE_RESUME_RUNTIME_CAPABILITY } from '../../../../../../src/shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { createFakeRpcClient } from '../../../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { structuredAgentSessionHostSupport } from '../../agent-session/mobile-structured-agent-session-host-support'
import type { StructuredAgentSessionHostSupport } from '../../agent-session/mobile-structured-agent-session-host-support'
import {
  useMobileNativeChatUsageLimit,
  type MobileNativeChatUsageLimit
} from '../../status/use-mobile-native-chat-usage-limit'

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() }
}))

const TURN_ITEM_ID = 'turn-item-limit-1'
const SESSION_ID = 'sess-usage-1'

function makeHostSupport(capabilities: readonly string[]): StructuredAgentSessionHostSupport {
  return {
    ...structuredAgentSessionHostSupport(capabilities),
    statusFeed: true,
    usageLimitAutoContinue: true,
    usageLimitContinueCancel: true
  }
}

function makeUsageLimitJournal(resetsAt: number): AgentJournalRenderItem[] {
  const words = agentSessionFailureWords(
    agentSessionFailureFact('usageLimitReached', { usageLimit: { resetsAt } }),
    { surface: 'row', agentName: 'Claude' }
  )
  return [
    {
      itemId: TURN_ITEM_ID,
      revision: 1,
      sequence: 1,
      observedAt: 1000,
      turnScope: { kind: 'turn', turnItemId: TURN_ITEM_ID },
      body: {
        kind: 'turn',
        turnId: 'turn-1',
        state: 'completed',
        outcome: 'failure',
        completedAt: 1000
      }
    },
    {
      itemId: 'status-limit-1',
      revision: 1,
      sequence: 2,
      observedAt: 1001,
      turnScope: { kind: 'turn', turnItemId: TURN_ITEM_ID },
      body: {
        kind: 'status',
        ...words
      }
    }
  ]
}

describe('useMobileNativeChatUsageLimit resume invariants', () => {
  let mounted: ReactTestRenderer | null = null

  afterEach(() => {
    if (mounted) {
      act(() => mounted?.unmount())
      mounted = null
    }
  })

  async function mountUsageLimit(hostSupport: StructuredAgentSessionHostSupport) {
    const futureReset = Date.now() + 30 * 60_000
    const client = createFakeRpcClient()
    const items = makeUsageLimitJournal(futureReset)
    let latest: MobileNativeChatUsageLimit | null = null

    function Harness(): null {
      latest = useMobileNativeChatUsageLimit(
        {
          client,
          sessionId: SESSION_ID,
          enabled: true,
          connected: true,
          hostSupport
        },
        { items, submissions: [] },
        { busy: false, send: async () => 'accepted' }
      )
      return null
    }

    await act(async () => {
      mounted = create(createElement(Harness))
    })

    const emitStatus = (state: 'scheduled' | 'cancelled' | 'failed' | 'off') => {
      act(() => {
        for (const stream of client.streams) {
          stream.emit({
            type: 'status',
            session: {
              sessionId: SESSION_ID,
              status: 'idle',
              usageLimitContinue: { turnItemId: TURN_ITEM_ID, resetsAt: futureReset, state }
            }
          })
        }
      })
    }

    return {
      client,
      futureReset,
      emitStatus,
      readLatest: () => latest
    }
  }

  it('returns null for resume when phone-resume.v1 capability is absent or state !== cancelled', async () => {
    const withoutCap = await mountUsageLimit(makeHostSupport([]))
    withoutCap.emitStatus('cancelled')
    expect(withoutCap.readLatest()?.autoContinue).toBe('cancelled')
    expect(withoutCap.readLatest()?.resume).toBeNull()

    act(() => mounted?.unmount())
    mounted = null

    const withCap = await mountUsageLimit(
      makeHostSupport([AGENT_SESSION_PHONE_USAGE_LIMIT_CONTINUE_RESUME_RUNTIME_CAPABILITY])
    )
    for (const state of ['scheduled', 'failed', 'off'] as const) {
      withCap.emitStatus(state)
      expect(withCap.readLatest()?.resume).toBeNull()
    }
  })

  it('sends agentSession.resumeUsageLimitContinue when cancelled and phone-resume.v1 is supported', async () => {
    const harness = await mountUsageLimit(
      makeHostSupport([AGENT_SESSION_PHONE_USAGE_LIMIT_CONTINUE_RESUME_RUNTIME_CAPABILITY])
    )
    harness.emitStatus('cancelled')

    const actions = harness.readLatest()
    expect(actions?.autoContinue).toBe('cancelled')
    expect(actions?.resume).not.toBeNull()

    await act(async () => {
      actions?.resume?.()
    })

    const resumeReq = harness.client.requests.find(
      (req) => req.method === 'agentSession.resumeUsageLimitContinue'
    )
    expect(resumeReq).toBeDefined()
    expect(resumeReq?.args[1]).toEqual({
      sessionId: SESSION_ID,
      turnItemId: TURN_ITEM_ID,
      resetsAt: harness.futureReset
    })
  })
})

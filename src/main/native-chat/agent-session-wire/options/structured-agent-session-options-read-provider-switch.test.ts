import { describe, expect, it } from 'vitest'
import type { AgentSessionConversationView } from '#shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import { CLAUDE_STRUCTURED_AGENT } from '../../../claude/structured/claude-structured-agent-definition'
import { CODEX_STRUCTURED_AGENT } from '../../../codex/structured/launch/codex-structured-agent-definition'
import { readStructuredAgentSessionOptions } from './structured-agent-session-options-read'
import { IN_PROCESS_OPTIONS_READER } from './structured-agent-session-resting-options'
import { structuredAgentSessionStatusSummary } from '../observations/structured-agent-session-status-summary'
import { savedStructuredAgentSessionStatus } from '../observations/structured-agent-session-saved-status'
import { structuredStatusSummariesEqual } from '../observations/structured-agent-session-status-summary-equality'
import type { StructuredAgentSessionStatusState } from '../observations/structured-agent-session-status-journal-projection'

const SESSION = 'session-switch-options'

function conversationView(
  provider: AgentSessionRecord['provider'],
  providerSwitchedAtFence?: number
): AgentSessionConversationView {
  return {
    schemaVersion: 2,
    sessionId: SESSION,
    provider,
    location: {
      executionHostId: 'local',
      wslDistro: null,
      workspaceId: 'wt-1',
      workspaceKind: 'git-worktree'
    },
    launchDirectory: '/tmp/wt-1',
    accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: '/tmp/claude' },
    providerHandleChain: [],
    createdAt: 100,
    updatedAt: 100,
    currentFence: (providerSwitchedAtFence ?? 0) + 1,
    neverStarted: false,
    leaseNeverAcquired: false,
    ownerObservation: {
      claimStatus: 'released',
      handoffStage: null,
      handoffOperationId: null,
      ownerProcess: null,
      reservedSpawnToken: null,
      provenHandleLinkId: null,
      leaseDeadlineAt: 0,
      lastRenewedAt: 0,
      deathEvidence: null,
      unreconciled: false
    },
    ...(providerSwitchedAtFence !== undefined ? { providerSwitchedAtFence } : {})
  }
}

function createOptionsContext(
  getRecord: () => AgentSessionConversationView,
  hooks: {
    onReadCatalog?: () => void
    onOptionsContext?: () => void
  } = {}
) {
  const agents = {
    definition: (agent: string) =>
      agent === 'codex' ? CODEX_STRUCTURED_AGENT : CLAUDE_STRUCTURED_AGENT,
    capabilities: (agent: string) =>
      (agent === 'codex' ? CODEX_STRUCTURED_AGENT : CLAUDE_STRUCTURED_AGENT).capabilities
  }
  return {
    serialize: async (_id: string, fn: () => Promise<unknown>) => fn(),
    openConversation: async () => ({
      params: { provider: getRecord().provider },
      child: null
    }),
    conversation: async () => ({
      params: { provider: getRecord().provider },
      journal: {
        physicalCursor: () => ({ epoch: 'saved', sequence: 0 }),
        reads: {
          cursor: async () => null,
          usageLimitCut: async () => null,
          optionsContext: async () => {
            hooks.onOptionsContext?.()
            return { goalSource: { goal: null } }
          }
        }
      }
    }),
    deps: {
      adapter: {},
      agents,
      logger: { warn: () => {}, info: () => {}, error: () => {}, debug: () => {} },
      store: { getConversation: () => getRecord(), getRecord: () => getRecord() },
      modelCatalog: {
        captureRead: () => undefined,
        read: async ({ agent }: { agent: string }) => {
          hooks.onReadCatalog?.()
          return {
            origin: 'probe' as const,
            fetchedAt: 0,
            models: [
              {
                id: agent === 'codex' ? 'gpt-6.3-astra' : 'claude-opus-5-6',
                label: agent === 'codex' ? 'Astra' : 'Opus',
                isDefault: true,
                efforts: ['medium']
              }
            ]
          }
        }
      }
    }
  }
}

describe('options read and status switch-fence tagging', () => {
  it('tags options results with agent and providerSwitchedAtFence (0 when never switched)', async () => {
    let record = conversationView('claude')
    const context = createOptionsContext(() => record)
    const first = await readStructuredAgentSessionOptions(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test harness provides all members read by readStructuredAgentSessionOptions.
      context as unknown as Parameters<typeof readStructuredAgentSessionOptions>[0],
      SESSION,
      IN_PROCESS_OPTIONS_READER
    )
    expect(first.agent).toBe('claude')
    expect(first.providerSwitchedAtFence).toBe(0)

    record = conversationView('codex', 4)
    const switched = await readStructuredAgentSessionOptions(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test harness provides all members read by readStructuredAgentSessionOptions.
      context as unknown as Parameters<typeof readStructuredAgentSessionOptions>[0],
      SESSION,
      IN_PROCESS_OPTIONS_READER
    )
    expect(switched.agent).toBe('codex')
    expect(switched.providerSwitchedAtFence).toBe(4)
  })

  it('rejects a read that crosses A -> B -> A mid-read even when provider returns to A', async () => {
    let record = conversationView('claude')
    const context = createOptionsContext(() => record, {
      onOptionsContext: () => {
        // Provider switched claude(0) -> codex(2) -> claude(3) after atRest() was memoized.
        record = conversationView('claude', 3)
      }
    })
    await expect(
      readStructuredAgentSessionOptions(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test harness provides all members read by readStructuredAgentSessionOptions.
        context as unknown as Parameters<typeof readStructuredAgentSessionOptions>[0],
        SESSION,
        IN_PROCESS_OPTIONS_READER
      )
    ).rejects.toThrow()
  })

  it('pairs record.provider with providerSwitchedAtFence in live and saved status summaries and equality', () => {
    const emptyState: StructuredAgentSessionStatusState = {
      summary: { status: 'idle', latestPrompt: '' },
      latestRequest: null,
      owesWork: false,
      pendingPromptIds: []
    }
    const baseRecord = conversationView('claude')
    const switchedRecord = conversationView('codex', 5)
    const liveBase = structuredAgentSessionStatusSummary({
      sessionId: SESSION,
      session: { params: { location: baseRecord.location, provider: 'claude' } },
      lastActivityAt: 100,
      record: baseRecord,
      state: emptyState,
      stopping: false,
      childWork: {},
      namingFailure: undefined,
      now: () => 100
    })
    const liveSwitched = structuredAgentSessionStatusSummary({
      sessionId: SESSION,
      // Simulate stale session.params.provider while record already moved to codex@5.
      session: { params: { location: switchedRecord.location, provider: 'claude' } },
      lastActivityAt: 100,
      record: switchedRecord,
      state: emptyState,
      stopping: false,
      childWork: {},
      namingFailure: undefined,
      now: () => 100
    })
    expect(liveBase.agent).toBe('claude')
    expect(liveBase.providerSwitchedAtFence).toBe(0)
    expect(liveSwitched.agent).toBe('codex')
    expect(liveSwitched.providerSwitchedAtFence).toBe(5)

    const savedBase = savedStructuredAgentSessionStatus(baseRecord)
    const savedRoundTrip = savedStructuredAgentSessionStatus(conversationView('claude', 7))
    expect(savedBase.providerSwitchedAtFence).toBe(0)
    expect(savedRoundTrip.providerSwitchedAtFence).toBe(7)
    expect(structuredStatusSummariesEqual(savedBase, savedRoundTrip)).toBe(false)
  })
})

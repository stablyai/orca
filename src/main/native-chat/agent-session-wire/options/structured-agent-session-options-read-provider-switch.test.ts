import { describe, expect, it } from 'vitest'
import {
  agentSessionConversationView,
  type AgentSessionConversationView
} from '#shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import { agentSessionRecordFixture } from '../../testing/agent-session-record-test-fixture'
import { CLAUDE_STRUCTURED_AGENT } from '../../../claude/structured/claude-structured-agent-definition'
import { CODEX_STRUCTURED_AGENT } from '../../../codex/structured/launch/codex-structured-agent-definition'
import { readStructuredAgentSessionOptions } from './structured-agent-session-options-read'
import { IN_PROCESS_OPTIONS_READER } from './structured-agent-session-resting-options'
import {
  renamedStructuredStatusSummary,
  retainedStructuredStatusSummaries,
  structuredAgentSessionStatusSummary
} from '../observations/structured-agent-session-status-summary'
import { savedStructuredAgentSessionStatus } from '../observations/structured-agent-session-saved-status'
import { structuredStatusSummariesEqual } from '../observations/structured-agent-session-status-summary-equality'

type ReadCtx = Parameters<typeof readStructuredAgentSessionOptions>[0]
type FeedDeps = Parameters<typeof retainedStructuredStatusSummaries>[1]
const SESSION = 'session-switch-options'
const noop = () => {}
const def = (a: string) => (a === 'codex' ? CODEX_STRUCTURED_AGENT : CLAUDE_STRUCTURED_AGENT)
const view = (provider: AgentSessionRecord['provider'], fence?: number) => {
  const b = agentSessionRecordFixture({
    sessionId: SESSION,
    provider,
    ...(fence !== undefined ? { providerSwitchedAtFence: fence } : {})
  })
  return agentSessionConversationView({
    ...b,
    lease: { ...b.lease, runtimeFence: (fence ?? 0) + 1 }
  })
}

function readOptionsWith(getRecord: () => AgentSessionConversationView, onCtx?: () => void) {
  const params = () => ({ provider: getRecord().provider })
  const reads = {
    cursor: async () => null,
    usageLimitCut: async () => null,
    optionsContext: async () => (onCtx?.(), { goalSource: { goal: null } })
  }
  const readCatalog = async ({ agent }: { agent: string }) => ({
    origin: 'probe' as const,
    fetchedAt: 0,
    models: [
      { id: agent === 'codex' ? 'gpt-6.3-astra' : 'claude-opus-5-6', label: agent, isDefault: true }
    ]
  })
  const ctx = {
    serialize: async (_id: string, fn: () => Promise<unknown>) => fn(),
    openConversation: async () => ({ params: params(), child: null }),
    conversation: async () => ({
      params: params(),
      journal: { physicalCursor: () => ({ epoch: 'saved', sequence: 0 }), reads }
    }),
    deps: {
      adapter: {},
      agents: { definition: def, capabilities: (a: string) => def(a).capabilities },
      logger: { warn: noop, info: noop, error: noop, debug: noop },
      store: { getConversation: getRecord, getRecord },
      modelCatalog: { captureRead: noop, read: readCatalog }
    }
  }
  return () =>
    readStructuredAgentSessionOptions(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test harness provides all members read by readStructuredAgentSessionOptions.
      ctx as unknown as ReadCtx,
      SESSION,
      IN_PROCESS_OPTIONS_READER
    )
}

const IDLE_STATE = {
  summary: { status: 'idle' as const, latestPrompt: '' },
  latestRequest: null,
  owesWork: false,
  pendingPromptIds: []
}
const live = (record: AgentSessionConversationView, provider: string) =>
  structuredAgentSessionStatusSummary({
    sessionId: SESSION,
    session: { params: { location: record.location, provider } },
    lastActivityAt: 100,
    record,
    state: IDLE_STATE,
    stopping: false,
    childWork: {},
    namingFailure: undefined,
    now: () => 100
  })

describe('options read and status switch-fence tagging', () => {
  it('tags options results, rejects A -> B -> A mid-read, and refuses rebranding retained rows', async () => {
    let record = view('claude')
    const read = readOptionsWith(() => record)
    expect(await read()).toMatchObject({ agent: 'claude', providerSwitchedAtFence: 0 })
    record = view('codex', 4)
    expect(await read()).toMatchObject({ agent: 'codex', providerSwitchedAtFence: 4 })
    record = view('claude')
    await expect(
      readOptionsWith(
        () => record,
        () => void (record = view('claude', 3))
      )()
    ).rejects.toThrow()

    const base = view('claude')
    const liveBase = live(base, 'claude')
    expect(liveBase).toMatchObject({ agent: 'claude', providerSwitchedAtFence: 0 })
    const liveCodex = live(view('codex', 5), 'claude')
    expect(liveCodex).toMatchObject({ agent: 'codex', providerSwitchedAtFence: 5 })
    const savedBase = savedStructuredAgentSessionStatus(base)
    const savedRT = savedStructuredAgentSessionStatus(view('claude', 7))
    expect(savedBase.providerSwitchedAtFence).toBe(0)
    expect(savedRT.providerSwitchedAtFence).toBe(7)
    expect(structuredStatusSummariesEqual(savedBase, savedRT)).toBe(false)

    const retained = {
      ...liveBase,
      hostExecutionOwned: true as const,
      hostExecutionPhase: 'ready' as const,
      permissionMode: 'accept-edits' as const,
      launchPermissionMode: 'accept-edits' as const,
      runningPermissionMode: 'accept-edits' as const
    }
    const deps = (r: AgentSessionConversationView) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: retained/renamed status helpers only read getConversation and namingFailure.
      ({ getConversation: () => r, namingFailure: () => undefined }) as unknown as FeedDeps
    const codex4 = deps({ ...view('codex', 4), permissionMode: 'ask' })
    const claude6 = deps({ ...view('claude', 6), permissionMode: 'ask' })
    expect(renamedStructuredStatusSummary(retained, codex4, SESSION)).toBeNull()
    const pubs = [{ summary: retained, firstInputSubmissionKey: null }]
    expect(retainedStructuredStatusSummaries(pubs, codex4)).toEqual([retained])
    expect(renamedStructuredStatusSummary(retained, claude6, SESSION)).toBeNull()
    const renamed = renamedStructuredStatusSummary(
      retained,
      deps({ ...base, conversationName: 'Renamed' }),
      SESSION
    )
    expect(renamed).toMatchObject({
      agent: 'claude',
      providerSwitchedAtFence: 0,
      conversationName: 'Renamed'
    })
  })
})

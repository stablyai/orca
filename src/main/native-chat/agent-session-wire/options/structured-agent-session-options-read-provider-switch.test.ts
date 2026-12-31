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
  const f = fence !== undefined ? { providerSwitchedAtFence: fence } : {}
  const b = agentSessionRecordFixture({ sessionId: SESSION, provider, ...f })
  const lease = { ...b.lease, runtimeFence: (fence ?? 0) + 1 }
  return agentSessionConversationView({ ...b, lease })
}

function readOptionsWith(getRecord: () => AgentSessionConversationView, onCtx?: () => void) {
  const params = () => ({ provider: getRecord().provider })
  const reads = {
    cursor: async () => null,
    usageLimitCut: async () => null,
    optionsContext: async () => (onCtx?.(), { goalSource: { goal: null } })
  }
  const modelOf = (agent: string) => (agent === 'codex' ? 'gpt-6.3-astra' : 'claude-opus-5-6')
  const read = async ({ agent }: { agent: string }) => ({
    origin: 'probe' as const,
    fetchedAt: 0,
    models: [{ id: modelOf(agent), label: agent, isDefault: true }]
  })
  const journal = { physicalCursor: () => ({ epoch: 'saved', sequence: 0 }), reads }
  const agents = { definition: def, capabilities: (a: string) => def(a).capabilities }
  const logger = { warn: noop, info: noop, error: noop, debug: noop }
  const store = { getConversation: getRecord, getRecord }
  const deps = { adapter: {}, agents, logger, store, modelCatalog: { captureRead: noop, read } }
  const ctx = {
    serialize: async (_id: string, fn: () => Promise<unknown>) => fn(),
    openConversation: async () => ({ params: params(), child: null }),
    conversation: async () => ({ params: params(), journal }),
    deps
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test harness provides all members read by readStructuredAgentSessionOptions.
  const c = ctx as unknown as ReadCtx
  return () => readStructuredAgentSessionOptions(c, SESSION, IN_PROCESS_OPTIONS_READER)
}

const IDLE = { summary: { status: 'idle' as const, latestPrompt: '' }, latestRequest: null }
const IDLE_STATE = { ...IDLE, owesWork: false, pendingPromptIds: [] }
const live = (record: AgentSessionConversationView, provider: string) => {
  const session = { params: { location: record.location, provider } }
  const r0 = { lastActivityAt: 100, state: IDLE_STATE, stopping: false, childWork: {} }
  return structuredAgentSessionStatusSummary({
    sessionId: SESSION,
    session,
    record,
    ...r0,
    namingFailure: undefined,
    now: () => 100
  })
}

describe('options read and status switch-fence tagging', () => {
  it('tags options results, rejects A -> B -> A mid-read, and refuses rebranding retained rows', async () => {
    let record = view('claude')
    const read = readOptionsWith(() => record)
    expect(await read()).toMatchObject({ agent: 'claude', providerSwitchedAtFence: 0 })
    record = view('codex', 4)
    expect(await read()).toMatchObject({ agent: 'codex', providerSwitchedAtFence: 4 })
    record = view('claude')
    const onCtx = () => void (record = view('claude', 3))
    await expect(readOptionsWith(() => record, onCtx)()).rejects.toThrow()

    const base = view('claude')
    const liveBase = live(base, 'claude')
    expect(liveBase).toMatchObject({ agent: 'claude', providerSwitchedAtFence: 0 })
    const liveCodex = live(view('codex', 5), 'claude')
    expect(liveCodex).toMatchObject({ agent: 'codex', providerSwitchedAtFence: 5 })
    const savedBase = savedStructuredAgentSessionStatus(base)
    const savedRT = savedStructuredAgentSessionStatus(view('claude', 7))
    const eq = structuredStatusSummariesEqual(savedBase, savedRT)
    expect([savedBase.providerSwitchedAtFence, savedRT.providerSwitchedAtFence, eq]).toEqual([
      0,
      7,
      false
    ])

    const perm = {
      permissionMode: 'accept-edits' as const,
      launchPermissionMode: 'accept-edits' as const,
      runningPermissionMode: 'accept-edits' as const
    }
    const own = { hostExecutionOwned: true as const, hostExecutionPhase: 'ready' as const }
    const retained = { ...liveBase, ...own, ...perm }
    const deps = (r: AgentSessionConversationView) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: retained/renamed status helpers only read getConversation and namingFailure.
      ({ getConversation: () => r, namingFailure: () => undefined }) as unknown as FeedDeps
    const codex4 = deps({ ...view('codex', 4), permissionMode: 'ask' })
    const claude6 = deps({ ...view('claude', 6), permissionMode: 'ask' })
    const r0 = renamedStructuredStatusSummary(retained, codex4, SESSION)
    const r1 = renamedStructuredStatusSummary(retained, claude6, SESSION)
    expect([r0, r1]).toEqual([null, null])
    const pubs = [{ summary: retained, firstInputSubmissionKey: null }]
    expect(retainedStructuredStatusSummaries(pubs, codex4)).toEqual([retained])
    const rn = renamedStructuredStatusSummary(
      retained,
      deps({ ...base, conversationName: 'Renamed' }),
      SESSION
    )
    expect(rn).toMatchObject({
      agent: 'claude',
      providerSwitchedAtFence: 0,
      conversationName: 'Renamed'
    })
  })
})

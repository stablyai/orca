import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '#shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { openReleasedHolder } from './agent-launch-resume-holder'

const hostMock = vi.hoisted(() => ({
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: types an initial value that the tests replace.
  record: null as AgentSessionRecord | null,
  onReveal: () => ({})
}))

vi.mock(
  '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry',
  () => ({
    getStructuredAgentSessionHost: () => ({
      sessionAgent: () => 'claude',
      deps: { store: { getRecord: () => hostMock.record } },
      revealSession: async () => ({
        sessionId: 'session-alpha-1',
        workspaceId: 'workspace-1',
        agent: 'claude',
        readable: true,
        ...hostMock.onReveal()
      })
    })
  })
)
vi.mock('../../../agent-session/installation/structured-agent-runtime-metadata', () => ({
  structuredAgentRuntimeMetadata: () => ({
    sessionHistory: {
      rowSessionId: (link: { handle: { nativeId: string } }) => link.handle.nativeId
    }
  })
}))
vi.mock('../../../../bots/team-share/teammate-rules', () => ({ callerTabPerson: () => 'owner' }))

const RELEASED = agentSessionLeaseFixture({ claimStatus: 'released', ownerProcess: null })
const refusal = {
  code: 'agent_session_ownership_unknown',
  details: {
    reason: 'conversationHeldElsewhere',
    owner: { sessionId: 'session-alpha-1', workspaceId: 'workspace-1' }
  }
}

function open(record: AgentSessionRecord, onReveal = () => ({})) {
  hostMock.record = record
  hostMock.onReveal = onReveal
  const context = { runtime: { publishStructuredAgentSessionTab: vi.fn(async () => {}) } }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test double carrying only the fields the code under test reads.
  const run = openReleasedHolder(context as never, refusal as never, {
    beforeCommit: true,
    worktreeId: 'workspace-1',
    agent: 'claude',
    providerSessionId: 'provider-session-alpha-1',
    activate: true
  })
  return { run, context }
}

describe('openReleasedHolder', () => {
  beforeEach(() => {
    hostMock.record = null
    hostMock.onReveal = () => ({})
  })

  it('opens the released chat that still continues the conversation', async () => {
    const { run, context } = open(agentSessionRecordFixture(RELEASED))
    await expect(run).resolves.toMatchObject({ sessionId: 'session-alpha-1' })
    expect(context.runtime.publishStructuredAgentSessionTab).toHaveBeenCalledOnce()
  })

  it('keeps the refusal after a /clear started a new conversation', async () => {
    const { run } = open({ ...agentSessionRecordFixture(RELEASED), providerHandleChain: [] })
    await expect(run).resolves.toBeNull()
  })

  it('keeps the refusal when a /clear lands while the chat opens', async () => {
    const { run, context } = open(agentSessionRecordFixture(RELEASED), () => {
      hostMock.record = { ...agentSessionRecordFixture(RELEASED), providerHandleChain: [] }
      return {}
    })
    await expect(run).resolves.toBeNull()
    expect(context.runtime.publishStructuredAgentSessionTab).not.toHaveBeenCalled()
  })

  it('refuses with the cause when the holding chat cannot be read', async () => {
    const { run, context } = open(agentSessionRecordFixture(RELEASED), () => ({
      readable: false,
      openRefusal: { code: 'agent_session_journal_unreadable', message: 'damaged' }
    }))
    await expect(run).rejects.toMatchObject({
      code: 'agent_session_journal_unreadable',
      beforeCommit: true
    })
    expect(context.runtime.publishStructuredAgentSessionTab).not.toHaveBeenCalled()
  })

  it('keeps the refusal when another client attached the chat since the refusal', async () => {
    const { run, context } = open(agentSessionRecordFixture(agentSessionLeaseFixture()))
    await expect(run).resolves.toBeNull()
    expect(context.runtime.publishStructuredAgentSessionTab).not.toHaveBeenCalled()
  })
})

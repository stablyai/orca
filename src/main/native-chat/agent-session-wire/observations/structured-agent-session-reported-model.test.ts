import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

import { AgentHookServer } from '../../../agent-hooks/server/agent-hook-server'
import { chatPaneKey } from '#shared/agent-session/view/structured-agent-session-projection'
import { agentSessionConversationView } from '#shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '#shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import {
  noteStructuredAgentSessionRuntimeOptions,
  structuredAgentSessionRuntimeReportedModel
} from '../options/structured-agent-session-ran-options'
import {
  renamedStructuredStatusSummary,
  structuredAgentSessionStatusSummary
} from './structured-agent-session-status-summary'

const SESSION = '11111111-1111-4111-8111-111111111111'

let server: AgentHookServer

beforeEach(() => {
  server = new AgentHookServer()
})

/** The model a chat's status row shows, from a ready child reporting `reported` and a record saving `saved`. */
function rowModel(
  reported: string | undefined,
  saved: string | undefined,
  withFallback = false
): {
  displayModel: string | undefined
  legacyModel: string | undefined
  reportedModel: string | null | undefined
} {
  const lease = agentSessionLeaseFixture({ sessionId: SESSION })
  const base = agentSessionRecordFixture(lease)
  const record = agentSessionConversationView({
    ...base,
    options: saved ? { model: saved } : {}
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double; the summary reads only the child's phase and report
  const child = { phase: 'ready', fence: 1, generation: 1 } as never
  noteStructuredAgentSessionRuntimeOptions(
    child,
    {
      ...(reported ? { model: reported } : {}),
      ...(withFallback ? { fallbackModel: undefined } : {})
    },
    true
  )
  const summary = structuredAgentSessionStatusSummary({
    sessionId: SESSION,
    session: {
      params: { location: base.location, provider: 'claude' },
      child
    },
    lastActivityAt: 5,
    record,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double; only the projected status and prompt matter
    state: { summary: { status: 'idle', latestPrompt: 'hi' }, pendingPromptIds: [] } as never,
    stopping: false,
    childWork: {},
    namingFailure: undefined,
    now: () => 5
  })
  server.ingestStructuredStatus(summary, {
    kind: 'structured-session',
    sessionId: SESSION,
    ...base.location
  })
  return {
    displayModel: server.getPublicStatusSnapshotForPane(chatPaneKey(SESSION))[0]?.model,
    legacyModel: summary.model,
    reportedModel: summary.reportedModel
  }
}

describe('a chat status row model', () => {
  it('shows the model the session reports when nothing is saved', () => {
    expect(rowModel('claude-opus-4', undefined)).toEqual({
      displayModel: 'claude-opus-4',
      legacyModel: undefined,
      reportedModel: 'claude-opus-4'
    })
  })

  it('keeps the reported model when the report also carries fallbackModel', () => {
    expect(rowModel('claude-opus-4', undefined, true).displayModel).toBe('claude-opus-4')
  })

  it('shows the reported model when it differs from the saved selection', () => {
    expect(rowModel('claude-opus-4', 'claude-sonnet-4')).toEqual({
      displayModel: 'claude-opus-4',
      legacyModel: 'claude-sonnet-4',
      reportedModel: 'claude-opus-4'
    })
  })

  it('falls back to the saved selection when nothing is reported', () => {
    expect(rowModel(undefined, 'claude-sonnet-4').displayModel).toBe('claude-sonnet-4')
  })

  it('falls back to the saved selection when the report is default', () => {
    expect(rowModel('default', 'claude-sonnet-4').displayModel).toBe('claude-sonnet-4')
  })

  it('clears a prior runtime report when the provider explicitly reports default', () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: runtime report state only reads phase and WeakMap identity.
    const child = { phase: 'ready', fence: 1, generation: 1 } as never
    noteStructuredAgentSessionRuntimeOptions(child, { model: 'claude-opus-4' })
    noteStructuredAgentSessionRuntimeOptions(child, { model: 'default' })
    expect(structuredAgentSessionRuntimeReportedModel(child)).toBeUndefined()
  })

  it('keeps the last report when an update leaves the model blank', () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: runtime report state only reads phase and WeakMap identity.
    const child = { phase: 'ready', fence: 1, generation: 1 } as never
    noteStructuredAgentSessionRuntimeOptions(child, { model: 'gpt-a' })
    noteStructuredAgentSessionRuntimeOptions(child, { model: '', reportedPermissionMode: 'ask' })
    expect(structuredAgentSessionRuntimeReportedModel(child)).toBe('gpt-a')
  })

  it('keeps a saved pick out of the report', () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: runtime report state only reads phase and WeakMap identity.
    const child = { phase: 'ready', fence: 1, generation: 1 } as never
    noteStructuredAgentSessionRuntimeOptions(child, { model: 'saved' }, true, undefined, 'running')
    expect(structuredAgentSessionRuntimeReportedModel(child)).toBe('running')
  })

  it('keeps a provider report received during startup over the captured snapshot', () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: runtime report state only reads phase and WeakMap identity.
    const child = { phase: 'ready', fence: 1, generation: 1 } as never
    noteStructuredAgentSessionRuntimeOptions(child, { model: 'latest-provider-model' })
    noteStructuredAgentSessionRuntimeOptions(child, { model: 'startup-snapshot-model' }, true)
    expect(structuredAgentSessionRuntimeReportedModel(child)).toBe('latest-provider-model')
  })

  it('falls back to the saved selection when the report is blank', () => {
    expect(rowModel('  ', 'claude-sonnet-4').displayModel).toBe('claude-sonnet-4')
  })

  it('stays absent when neither exists', () => {
    expect(rowModel(undefined, undefined).displayModel).toBeUndefined()
  })

  it('moves the legacy model field when another device changes the saved pick', () => {
    expect(rowModel('claude-opus-4', 'claude-sonnet-4').legacyModel).toBe('claude-sonnet-4')
    expect(rowModel('claude-opus-4', 'claude-haiku-4').legacyModel).toBe('claude-haiku-4')
  })
})

describe('a renamed chat status row model', () => {
  it('keeps the reported display model and moves the legacy saved model field', () => {
    const base = agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId: SESSION }))
    const record = agentSessionConversationView({ ...base, options: { model: 'claude-sonnet-4' } })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double; the rename reads only the model fields and carries the rest
    const previous = {
      sessionId: SESSION,
      agent: record.provider,
      model: 'claude-opus-4',
      reportedModel: 'claude-opus-4',
      savedModel: 'claude-haiku-4'
    } as never
    const renamed = renamedStructuredStatusSummary(
      previous,
      { getConversation: () => record, namingFailure: () => undefined },
      SESSION
    )
    expect(renamed).toMatchObject({
      model: 'claude-sonnet-4',
      reportedModel: 'claude-opus-4',
      savedModel: 'claude-sonnet-4'
    })
  })
})

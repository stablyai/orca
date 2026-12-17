import { expect, it } from 'vitest'
import {
  applyAgentSessionRecordCommand,
  type AgentSessionRecordCommand,
  type AgentSessionRecordCommandResult
} from '../../../runtime/agent-session/records/agent-session-record-command'
import { agentSessionRecordFixture } from '../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { claudeAndCodexDeclared } from '../providers/testing/structured-agent-session-adapter-router.test-fixture'
import { createStructuredAgentSessionLogger } from '../host/structured-agent-session-logger'
import type {
  StructuredAgentSessionHostSession,
  StructuredAgentSessionProviderChild
} from '../host/structured-agent-session-host-types'
import {
  noteStructuredAgentSessionReportedOptions,
  readStructuredAgentSessionExecutionIdentity,
  recordStructuredAgentSessionRanOptions
} from './structured-agent-session-ran-options'

import { recordPreClearMessageIds } from './structured-agent-session-launch-reset'

type Context = Parameters<typeof recordStructuredAgentSessionRanOptions>[0]

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Observation fixtures provide every accessed store/session member; omitted collaborators are never read.
const fixture = <T>(value: Partial<T>): T => value as T

function observationContext() {
  const child: StructuredAgentSessionProviderChild = {
    generation: 'generation-1',
    fence: 7,
    phase: 'ready'
  }
  let record = agentSessionRecordFixture()
  const context: Context = {
    deps: {
      store: fixture<Context['deps']['store']>({
        getRecord: () => record,
        updateRecord: async <C extends AgentSessionRecordCommand>(
          _id: string,
          command: C
        ): Promise<AgentSessionRecordCommandResult<C>> => {
          const applied = applyAgentSessionRecordCommand(record, command)
          record = applied.record
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the reducer returns the discriminated result for C.
          return applied.result as AgentSessionRecordCommandResult<C>
        }
      }),
      logger: createStructuredAgentSessionLogger(),
      agents: claudeAndCodexDeclared()
    },
    sessions: new Map([[record.sessionId, fixture<StructuredAgentSessionHostSession>({ child })]]),
    now: () => 32_000
  }
  return { context, child, sessionId: record.sessionId, readRecord: () => record }
}

it('clears applied identity when the next executed handover names no model', async () => {
  const { context, child, sessionId } = observationContext()
  await recordStructuredAgentSessionRanOptions(context, sessionId, 7, {
    executed: { model: 'old-model' }
  })
  expect(readStructuredAgentSessionExecutionIdentity(child)?.applied?.model).toBe('old-model')
  await recordStructuredAgentSessionRanOptions(context, sessionId, 7, {
    executed: { effort: 'high' }
  })
  expect(readStructuredAgentSessionExecutionIdentity(child)?.applied).toBeNull()
})

it('clears reported and confirmed identity on default, defaulted and missing-model reports', async () => {
  const { context, child, sessionId } = observationContext()
  await noteStructuredAgentSessionReportedOptions(context, sessionId, 7, {
    model: 'old-model',
    confirmed: ['model']
  })
  expect(readStructuredAgentSessionExecutionIdentity(child)?.reported?.confirmed).toBe(true)
  await noteStructuredAgentSessionReportedOptions(context, sessionId, 7, { model: 'default' })
  expect(readStructuredAgentSessionExecutionIdentity(child)?.reported).toBeNull()
  await noteStructuredAgentSessionReportedOptions(context, sessionId, 7, {
    model: 'old-model',
    confirmed: ['model']
  })
  await noteStructuredAgentSessionReportedOptions(context, sessionId, 7, {
    model: 'default-choice',
    defaulted: ['model']
  })
  expect(readStructuredAgentSessionExecutionIdentity(child)?.reported).toBeNull()
  await noteStructuredAgentSessionReportedOptions(context, sessionId, 7, {
    model: 'old-model',
    confirmed: ['model']
  })
  await noteStructuredAgentSessionReportedOptions(context, sessionId, 7, {})
  expect(readStructuredAgentSessionExecutionIdentity(child)?.reported).toBeNull()
})

it('clears applied identity when a later handover has no execution evidence', async () => {
  const { context, child, sessionId } = observationContext()
  for (const handed of [{ message: { model: 'selected-only' } }, {}]) {
    await recordStructuredAgentSessionRanOptions(context, sessionId, 7, {
      clientMessageId: 'previous-input',
      executed: { model: 'old-model' }
    })
    expect(readStructuredAgentSessionExecutionIdentity(child)?.applied).toEqual({
      model: 'old-model',
      observedAt: 32_000,
      inputId: 'previous-input'
    })
    await recordStructuredAgentSessionRanOptions(context, sessionId, 7, {
      clientMessageId: 'next-input',
      ...handed
    })
    expect(readStructuredAgentSessionExecutionIdentity(child)?.applied).toBeNull()
  }
})

it('recovers saved choice from a delayed report without inventing an applied observation', async () => {
  const { context, child, sessionId, readRecord } = observationContext()
  await recordStructuredAgentSessionRanOptions(context, sessionId, 7, {
    clientMessageId: 'input-awaiting-report',
    executed: {}
  })
  context.now = () => 33_000
  await noteStructuredAgentSessionReportedOptions(context, sessionId, 7, {
    model: 'reported-model',
    confirmed: ['model']
  })
  expect(readRecord().options?.model).toBe('reported-model')
  expect(readStructuredAgentSessionExecutionIdentity(child)).toEqual({
    fence: 7,
    applied: null,
    reported: { model: 'reported-model', observedAt: 33_000, confirmed: true }
  })
  context.now = () => 34_000
  await recordStructuredAgentSessionRanOptions(context, sessionId, 7, {
    clientMessageId: 'input-with-execution',
    executed: { model: 'executed-model' }
  })
  expect(readStructuredAgentSessionExecutionIdentity(child)?.applied).toEqual({
    model: 'executed-model',
    observedAt: 34_000,
    inputId: 'input-with-execution'
  })
})

it('retains direct execution identity while the real clear reducer suppresses saved-option refill', async () => {
  const { context, child, sessionId, readRecord } = observationContext()
  await recordStructuredAgentSessionRanOptions(context, sessionId, 7, {
    executed: { model: 'seed-model' }
  })
  await context.deps.store.updateRecord(sessionId, {
    kind: 'options',
    args: { sessionId, fence: 7, now: 33_000, options: {} }
  })
  const session = context.sessions.get(sessionId)!
  recordPreClearMessageIds(session, ['model'], ['queued-before-clear'])
  context.now = () => 34_000
  await recordStructuredAgentSessionRanOptions(context, sessionId, 7, {
    clientMessageId: 'queued-before-clear',
    executed: { model: 'executed-model' }
  })
  expect(readRecord().options).toEqual({})
  expect(readStructuredAgentSessionExecutionIdentity(child)?.applied).toEqual({
    model: 'executed-model',
    observedAt: 34_000,
    inputId: 'queued-before-clear'
  })
})

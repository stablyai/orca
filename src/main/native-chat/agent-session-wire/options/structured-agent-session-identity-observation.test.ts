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

type Context = Parameters<typeof recordStructuredAgentSessionRanOptions>[0]

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Observation fixtures provide every accessed store/session member; omitted collaborators are never read.
const fixture = <T>(value: Partial<T>): T => value as T

function observationContext() {
  const child: StructuredAgentSessionProviderChild = {
    generation: 'generation-1',
    fence: 7,
    phase: 'ready'
  }
  const record = agentSessionRecordFixture()
  const context: Context = {
    deps: {
      store: fixture<Context['deps']['store']>({
        getRecord: () => record,
        updateRecord: async <C extends AgentSessionRecordCommand>(
          _id: string,
          command: C
        ): Promise<AgentSessionRecordCommandResult<C>> => {
          const applied = applyAgentSessionRecordCommand(record, command)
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
  return { context, child, sessionId: record.sessionId }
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

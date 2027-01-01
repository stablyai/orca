import { expect, it } from 'vitest'
import {
  providerDiagnostic,
  providerDiagnosticOf,
  withProviderDiagnostic
} from '#shared/agent-session/failures/agent-session-failure'
import { AcpAgentError } from '../transport/acp-errors'
import { prepareAcpMessageOptions } from './acp-message-execution-options'
import {
  AgentSessionOptionNeedsConsentError,
  AgentSessionOptionRejectedError
} from '../../native-chat/agent-session-wire/options/structured-agent-session-option-error'

function sessionFor(rejectKey: 'model' | 'effort') {
  const appliedInput = new Map<string, string>()
  const options = {
    modes: null,
    configOptions: [],
    appliedInput,
    write: (key: string, value: string) => ({ method: 'config', configId: key, value }),
    adoptSatisfiedWrite: () => false,
    matchesNativeRestoredOption: () => false,
    offersEffort: () => true,
    refusesEffort: () => false,
    invalidateInput: () => {},
    adoptConfigOptions: () => {},
    currentModel: () => 'openai/previous'
  }
  const session = {
    spec: {
      agent: 'gajae-code',
      dialect: { requiresModelWrite: false, chatModelSplitsVariant: false }
    },
    options,
    turns: { steerCancel: { is: () => false }, running: false }
  }
  const setOption = async (key: string) => {
    if (key === rejectKey) {
      throw new AcpAgentError(-32602, 'invalid params')
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fake supplies only the session fields these option paths read.
  return { session: session as never, setOption }
}

function rejected(error: unknown): AgentSessionOptionRejectedError {
  expect(error).toBeInstanceOf(AgentSessionOptionRejectedError)
  if (!(error instanceof AgentSessionOptionRejectedError)) {
    throw error
  }
  return error
}

it('marks only the failed option key when a later effort write rejects after a model switch', async () => {
  const { session, setOption } = sessionFor('effort')
  const error = await prepareAcpMessageOptions(
    session,
    { model: 'openai/next', effort: 'high' },
    setOption,
    () => true
  ).catch((caught: unknown) => caught)
  expect(rejected(error).optionKey).toBe('effort')
})

it('preserves the needs-consent refusal class and diagnostic when marking its option key', async () => {
  const { session } = sessionFor('model')
  const diagnostic = providerDiagnostic('confirm the model in this chat', 'person')
  const error = await prepareAcpMessageOptions(
    session,
    { model: 'openai/next', effort: 'high' },
    async () => {
      throw withProviderDiagnostic(
        new AgentSessionOptionNeedsConsentError('needs consent'),
        diagnostic
      )
    },
    () => true
  ).catch((caught: unknown) => caught)
  expect(error).toBeInstanceOf(AgentSessionOptionNeedsConsentError)
  expect(error).toMatchObject({ optionKey: 'model', keepsMessage: true })
  expect(providerDiagnosticOf(error)).toEqual(diagnostic)
})

it('marks a rejected model write as the model option', async () => {
  const { session, setOption } = sessionFor('model')
  const error = await prepareAcpMessageOptions(
    session,
    { model: 'openai/next', effort: 'high' },
    setOption,
    () => true
  ).catch((caught: unknown) => caught)
  expect(rejected(error).optionKey).toBe('model')
  expect(rejected(error).cause).toMatchObject({ code: -32602 })
})

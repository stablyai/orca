import { expect, it } from 'vitest'
import { harness } from '../../../../../native-chat/agent-model-catalog/agent-model-catalog-account-list-test-support'
import { partialRuntimeStore } from '../../../../construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../../../orca-runtime'
import { RpcDispatcher } from '../../../dispatcher'
import { STRUCTURED_AGENT_SESSION_OPTIONS_READ_METHODS } from './structured-agent-session-options-read'

it('serves Claude host models for claude-agent-teams via agentSession.modelCatalog', async () => {
  const { service } = harness('claude')
  const runtime = new OrcaRuntimeService(partialRuntimeStore())
  runtime.structuredAgentModelCatalog = async () => service
  const dispatcher = new RpcDispatcher({
    runtime,
    methods: STRUCTURED_AGENT_SESSION_OPTIONS_READ_METHODS
  })

  const reply = await dispatcher.dispatch({
    id: 'teams-catalog',
    authToken: 'test',
    method: 'agentSession.modelCatalog',
    params: { agent: 'claude-agent-teams', waitForListing: true }
  })

  expect(reply).toMatchObject({
    ok: true,
    result: {
      origin: 'probe',
      models: [
        { id: 'gpt-a', label: 'gpt-a' },
        { id: 'gpt-b', label: 'gpt-b' },
        { id: 'gpt-c', label: 'gpt-c' }
      ]
    }
  })
})

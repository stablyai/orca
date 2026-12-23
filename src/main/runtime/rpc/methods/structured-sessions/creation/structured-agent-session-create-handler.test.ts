import { expect, it } from 'vitest'
import { AGENT_DEFAULT_MODEL_CONSENT_OPTION_ID } from '#shared/agent-session/options/selection/agent-default-model-consent'
import { takeAgentDefaultModelConsent } from '../../../../../native-chat/agent-session-wire/options/agent-default-model-consents'
import { handleStructuredAgentSessionCreate } from './structured-agent-session-create-handler'
import { structuredAgentSessionCreateIntentFingerprint } from './structured-agent-session-create-intent'

it('withdraws a default-model agreement when the create is refused', async () => {
  const params = {
    envelope: {
      sessionId: 'refused-consent-chat',
      clientOperationId: 'op-1',
      expectedRuntimeFence: null,
      payloadFingerprint: ''
    },
    worktree: 'wt',
    agent: 'codex',
    options: { [AGENT_DEFAULT_MODEL_CONSENT_OPTION_ID]: 'synlab/model-a' }
  }
  params.envelope.payloadFingerprint = structuredAgentSessionCreateIntentFingerprint(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads the create params shape used here.
    params as never
  )
  const ctx = {
    caller: { kind: 'desktop' },
    plugin: undefined,
    clientCapabilities: [],
    runtime: {
      resolveStructuredAgentSessionCreateIntent: async () => {
        throw new Error('preparation refused')
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the test supplies the minimal handler context needed for the refusal path.
  const handled = params as never
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the test supplies the minimal handler context needed for the refusal path.
  const handlerCtx = ctx as never
  const result = await handleStructuredAgentSessionCreate(handled, handlerCtx)
  expect(result).toMatchObject({ ok: false })
  expect(takeAgentDefaultModelConsent('refused-consent-chat', 'synlab/model-a')).toBe(false)
})

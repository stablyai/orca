import { expect, it } from 'vitest'
import { acpLaunchSpecFor } from '../../../../acp/launch/acp-launch-registry'
import { acpStructuredAgentDefinition } from '../../../../acp/session/acp-structured-agent-definitions'
import { structuredAgentsDeclaringNothing } from '../../providers/testing/structured-agent-session-adapter-router.test-fixture'
import { createTestParams } from './structured-agent-session-create.test-fixture'
import {
  hostTestAttachParams,
  HOST_TEST_LOCATION
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createRestTestRig,
  REST_TEST_CALLER
} from './structured-agent-session-rest-test-rig.test-fixture'

it('allows international Qoder in ordinary chats but refuses create and attach in a bot home', async () => {
  const rig = await createRestTestRig({
    agents: structuredAgentsDeclaringNothing([
      acpStructuredAgentDefinition(acpLaunchSpecFor('qoder')!)
    ]),
    isBotHome: (workspaceId) => workspaceId === HOST_TEST_LOCATION.workspaceId
  })
  const qoder = {
    agent: 'qoder',
    provider: 'qoder',
    accountHome: { variable: 'QODER_CONFIG_DIR', path: rig.root },
    providerHandle: undefined
  } as const
  try {
    const ordinary = createTestParams(
      undefined,
      {
        ...qoder,
        location: { ...HOST_TEST_LOCATION, workspaceId: 'regular' }
      },
      'regular-chat'
    )
    expect(await rig.host.create(REST_TEST_CALLER, ordinary)).toMatchObject({ ok: true })
    const denied = { ok: false, refusal: { code: 'structured_agent_session_unsupported' } }
    const create = createTestParams(undefined, qoder)
    expect(await rig.host.create(REST_TEST_CALLER, create)).toMatchObject(denied)
    expect(
      await rig.host.attach(REST_TEST_CALLER, hostTestAttachParams(null, qoder))
    ).toMatchObject(denied)
    expect(rig.store.getRecord(create.envelope.sessionId)).toBeNull()
  } finally {
    await rig.dispose()
  }
})

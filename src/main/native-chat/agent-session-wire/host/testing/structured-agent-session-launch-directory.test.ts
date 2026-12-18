import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { AgentSessionPreSpawnError } from '../../providers/structured-agent-session-adapter-errors'
import {
  HOST_TEST_SESSION,
  hostTestAttachParams
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createRestTestRig,
  REST_TEST_CALLER
} from './structured-agent-session-rest-test-rig.test-fixture'

it('only recreates a failed chat in its original launch folder', async () => {
  const rig = await createRestTestRig()
  onTestFinished(() => rig.dispose())
  const launch = (folder?: string) =>
    rig.host.attach(REST_TEST_CALLER, hostTestAttachParams(null, { providerHandle: undefined }), {
      hostLaunchDirectory: folder ? join(rig.root, folder) : undefined
    })
  rig.adapter.acquire.mockRejectedValueOnce(
    new AgentSessionPreSpawnError('missing CLI', { reason: 'cliMissing' })
  )
  expect(await launch('api')).toMatchObject({
    ok: false,
    refusal: { code: 'agent_session_operation_invalid' }
  })
  const failed = rig.store.getRecord(HOST_TEST_SESSION)
  expect(failed?.launchDirectory).toBe(join(rig.root, 'api'))

  for (const folder of ['web', undefined]) {
    expect(await launch(folder)).toMatchObject({
      ok: false,
      refusal: { code: 'agent_session_conflict' }
    })
  }
  expect(rig.store.getRecord(HOST_TEST_SESSION)).toEqual(failed)
  expect(await launch('api')).toMatchObject({ ok: true })
})

import { expect, it, vi } from 'vitest'
import {
  createTestParams,
  CREATE_TEST_CALLER
} from '../host/testing/structured-agent-session-create.test-fixture'
import { HOST_TEST_SESSION } from '../host/testing/structured-agent-session-host-test-data.test-fixture'
import { createRestTestRig } from '../host/testing/structured-agent-session-rest-test-rig.test-fixture'

it('commits a valid model and effort together to one chat and leaves an invalid pair unapplied', async () => {
  const rig = await createRestTestRig()
  const otherSessionId = 'session-beta'
  try {
    for (const sessionId of [HOST_TEST_SESSION, otherSessionId]) {
      const created = await rig.host.create(
        CREATE_TEST_CALLER,
        createTestParams(undefined, { options: { model: 'gpt-6.2-sol', effort: 'low' } }, sessionId)
      )
      expect(created.ok).toBe(true)
    }
    vi.spyOn(rig.host, 'readModelCatalog').mockResolvedValue({
      origin: 'probe',
      fetchedAt: 1,
      models: [
        {
          id: 'gpt-6.2-sol',
          label: 'Sol',
          isDefault: true,
          efforts: [{ value: 'low', label: 'Low' }]
        },
        {
          id: 'gpt-6.2-astra',
          label: 'Astra',
          isDefault: false,
          efforts: [{ value: 'high', label: 'High' }]
        }
      ]
    })
    const home = { sessionId: HOST_TEST_SESSION, assertTarget: () => {} }
    await expect(
      rig.host.mutations.configureModel({ ...home, model: 'gpt-6.2-astra', effort: 'low' })
    ).rejects.toMatchObject({
      refusal: { message: 'Effort low is not supported for gpt-6.2-astra. Available levels: high.' }
    })
    expect(await rig.host.mutations.configureModel(home)).toMatchObject({
      model: 'gpt-6.2-sol',
      effort: 'low'
    })
    await rig.host.mutations.configureModel({ ...home, model: 'gpt-6.2-astra', effort: 'high' })

    const restarted = await rig.restart()
    expect(await restarted.mutations.configureModel(home)).toMatchObject({
      model: 'gpt-6.2-astra',
      effort: 'high'
    })
    expect(
      await restarted.mutations.configureModel({ ...home, sessionId: otherSessionId })
    ).toMatchObject({
      model: 'gpt-6.2-sol',
      effort: 'low'
    })
    expect(rig.adapter.acquire).not.toHaveBeenCalled()
  } finally {
    await rig.dispose()
  }
})

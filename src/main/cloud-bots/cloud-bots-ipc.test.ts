import { describe, expect, it, vi } from 'vitest'

const handle = vi.fn()
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => '/nonexistent' },
  ipcMain: { handle, removeHandler: vi.fn() }
}))

const { handleCloudBotsCall, registerCloudBotsHandlers } = await import('./cloud-bots-ipc')
const { createCloudBotsC1Fake } = await import('./cloud-bots-c1-fake.test-fixture')
const { createCloudBotsClient } = await import('./cloud-bots-client')
const { createBotsTokenCache } = await import('./cloud-bots-token-mint')
const { CLOUD_BOTS_IPC_CHANNELS } =
  await import('../../shared/cloud-bots-ipc/cloud-bots-ipc-contract')

function fakeClient() {
  const fake = createCloudBotsC1Fake()
  const identity = () => ({ userId: 'user_alex', orgId: 'org_acme' })
  const client = createCloudBotsClient({
    baseUrl: 'https://connector.test',
    identity,
    tokens: createBotsTokenCache({
      identity,
      mint: async () => ({
        ok: true,
        value: { token: 'bots-token-1', expiresAt: Date.now() + 300_000 }
      })
    }),
    fetchImpl: fake.fetch
  })
  return { fake, client }
}

describe('cloud bots IPC', () => {
  it('registers status and call', () => {
    registerCloudBotsHandlers('/nonexistent')
    expect(handle.mock.calls.map(([channel]) => channel)).toEqual([
      CLOUD_BOTS_IPC_CHANNELS.status,
      CLOUD_BOTS_IPC_CHANNELS.call
    ])
  })

  it('routes an op through the client to the connector', async () => {
    const { client, fake } = fakeClient()
    const result = await handleCloudBotsCall(client, {
      op: 'stopRun',
      params: { runId: 'cbr_0123456789abcdef01234567', body: { v: 1, requestId: 'req_stop_1' } }
    })
    expect(result).toMatchObject({ ok: true, value: { run: { phase: 'stopped' } } })
    expect(fake.calls).toEqual(['POST /v1/cloud-bots/runs/cbr_0123456789abcdef01234567/stop'])
  })

  it('refuses an unknown op without a request', async () => {
    const { client, fake } = fakeClient()
    expect(await handleCloudBotsCall(client, { op: 'toString', params: {} })).toEqual({
      ok: false,
      error: { code: 'invalid_params', status: null }
    })
    expect(fake.calls).toEqual([])
  })
})

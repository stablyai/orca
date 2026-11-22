import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => '/nonexistent' },
  ipcMain: { handle: vi.fn(), removeHandler: vi.fn() }
}))

const { handleCloudBotsCall } = await import('./cloud-bots-ipc')
const { createCloudBotsC1Fake } = await import('./cloud-bots-c1-fake.test-fixture')
const { createCloudBotsClient } = await import('./cloud-bots-client')
const { createBotsTokenCache } = await import('./cloud-bots-token-mint')

const NOW = 1_795_000_000_000

function fakeClient() {
  const fake = createCloudBotsC1Fake()
  const identity = () => ({ userId: 'user_alex', orgId: 'org_acme' })
  const client = createCloudBotsClient({
    baseUrl: 'https://connector.test',
    identity,
    tokens: createBotsTokenCache({
      identity,
      now: () => NOW,
      mint: async () => ({ ok: true, value: { token: 'bots-token-1', expiresAt: NOW + 300_000 } })
    }),
    fetchImpl: fake.fetch
  })
  return { fake, client }
}

describe('cloud bots IPC', () => {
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

  it('never hands a workspace access assertion to the renderer', async () => {
    const { client, fake } = fakeClient()
    expect(
      await handleCloudBotsCall(client, {
        op: 'workspaceAccess',
        params: {
          runId: 'cbr_0123456789abcdef01234567',
          workspaceId: 'cbw_0123456789abcdef01234567',
          body: { v: 1, action: 'open' }
        }
      })
    ).toEqual({ ok: false, error: { code: 'invalid_params', status: null } })
    expect(fake.calls).toEqual([])
  })
})

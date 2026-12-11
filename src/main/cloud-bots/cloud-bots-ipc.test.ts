import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => '/nonexistent' },
  ipcMain: { handle: vi.fn(), removeHandler: vi.fn() }
}))

const { accessBody, cancelCloudBotsCall, handleCloudBotsCall } = await import('./cloud-bots-ipc')
const { WorkspaceAccessRequest } = await import('../../shared/cloud-bots/cloud-bots-inspect-wire')
const { createCloudBotsC1Fake } = await import('./cloud-bots-c1-fake.test-fixture')
const { createCloudBotsClient } = await import('./cloud-bots-client')
const { createBotsTokenCache } = await import('./cloud-bots-token-mint')

const NOW = 1_795_000_000_000

function fakeClient(fetchImpl?: typeof globalThis.fetch) {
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
    fetchImpl: fetchImpl ?? fake.fetch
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

  it('asks for a kept old disk by its sandbox, and for a takeover without one', () => {
    const target = {
      runId: 'cbr_0123456789abcdef01234567',
      workspaceId: 'cbw_0123456789abcdef01234567'
    }
    const saved = accessBody({ ...target, sandboxId: 'sbx_old' }, 'grant')
    expect(saved).toEqual({ v: 1, action: 'grant', sandboxId: 'sbx_old' })
    expect(WorkspaceAccessRequest.parse(saved)).toEqual(saved)
    expect(accessBody(target, 'wake')).toEqual({ v: 1, action: 'wake' })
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

  it('aborts an in-flight long poll only for the window that cancels it, quietly', async () => {
    let seen: AbortSignal | undefined
    // A long poll that only ends when its request is aborted.
    const hanging: typeof globalThis.fetch = (_url, init) => {
      seen = init?.signal ?? undefined
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason))
      })
    }
    const { client } = fakeClient(hanging)
    const inFlight = new Map<string, AbortController>()
    const call = handleCloudBotsCall(
      client,
      {
        op: 'runBoard',
        params: { runId: 'cbr_0123456789abcdef01234567', after: 3, waitMs: 25_000 },
        callId: 'poll-1'
      },
      { owner: 1, inFlight }
    )
    await vi.waitFor(() => expect(seen).toBeDefined())
    // Another window with the same id neither cancels it nor takes the id.
    cancelCloudBotsCall('poll-1', { owner: 2, inFlight })
    expect(seen?.aborted).toBe(false)
    cancelCloudBotsCall('poll-1', { owner: 1, inFlight })
    expect(await call).toEqual({ ok: false, error: { code: 'cancelled', status: null } })
    expect(seen?.aborted).toBe(true)
    expect(inFlight.size).toBe(0)
  })

  it('refuses a malformed call id without a request', async () => {
    const { client, fake } = fakeClient()
    expect(
      await handleCloudBotsCall(client, {
        op: 'getRun',
        params: { runId: 'cbr_0123456789abcdef01234567' },
        callId: 'not a/valid id'
      })
    ).toEqual({ ok: false, error: { code: 'invalid_params', status: null } })
    expect(fake.calls).toEqual([])
  })
})

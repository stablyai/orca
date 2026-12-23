import { describe, expect, it, vi } from 'vitest'
import { createFakeRpcClient } from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { beginGoogle } from './connect-host-trip'

vi.mock('../../platform/external-links/external-link', () => ({
  canOpenExternalLink: () => true,
  openExternalLink: async () => true
}))

const EXPIRED = 'The Google sign-in expired. Start again in Orca.'

/** Starts a Google trip whose host answers the start with `status`. */
async function startedWith(status: Record<string, unknown>) {
  const client = createFakeRpcClient({ getLastConnectedAt: () => 1, getGeneration: () => 1 })
  const begun = beginGoogle(
    client,
    {},
    () => true,
    () => {}
  )
  await vi.waitFor(() => expect(client.requests[0]?.method).toBe('google.signIn.start'))
  client.requests[0]!.resolve({
    id: 'rpc-1',
    ok: true,
    result: { flowId: 'f1', revision: 1, phase: 'failed', error: EXPIRED, ...status },
    _meta: { runtimeId: 'r1' }
  })
  return begun
}

describe("a host's coded Google sign-in failure on the phone", () => {
  it('keeps the HOST_COPY code beside the English', async () => {
    await expect(startedWith({ errorCode: 'googleSignInExpired' })).resolves.toEqual({
      ok: false,
      error: EXPIRED,
      errorCode: 'googleSignInExpired'
    })
  })

  it('keeps the English when an older host sends no code or a newer one sends a bad shape', async () => {
    await expect(startedWith({})).resolves.toMatchObject({ ok: false, error: EXPIRED })
    const malformed = await startedWith({ errorCode: 7, errorParams: 'x' })
    expect(malformed).toMatchObject({ ok: false, error: EXPIRED })
    expect(malformed).not.toHaveProperty('errorCode', expect.anything())
  })
})

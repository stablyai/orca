// The desktop's own browser.tabCreate for a relayed client is worded for that client if the WSL
// host refuses it (stopped mid-session): a paired desktop client is not told "from your phone".
import { describe, expect, it, vi } from 'vitest'
import type {
  MobileDesktopRelayCallOptions,
  MobileDesktopRelayHosts
} from './mobile-desktop-relay-hosts'
import { createRelayedBrowserTab } from './relayed-browser-tab-create'

async function tabCreateOptions(
  delegatedScope?: 'runtime'
): Promise<MobileDesktopRelayCallOptions | undefined> {
  const call = vi.fn<MobileDesktopRelayHosts['call']>(async () => ({
    id: 'x',
    ok: true,
    result: {},
    _meta: { runtimeId: 'rt-1' }
  }))
  const link = {
    environmentId: 'wsl-1',
    phone: { delegatedScope, reply: vi.fn() },
    opened: Promise.resolve({ host: { environmentId: 'wsl-1', pairingRevision: 1 } }),
    abortController: new AbortController(),
    replies: {
      // The client's own admission read on its delegated socket.
      request: async () => ({ id: 'a', ok: true, result: {}, _meta: { runtimeId: 'rt-1' } }),
      text: () => null
    }
  }
  const created = await createRelayedBrowserTab({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tabCreate reads only call and browserHostClientId.
    hosts: { call, browserHostClientId: () => 'client-1' } as unknown as MobileDesktopRelayHosts,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tabCreate reads only these link fields.
    link: link as unknown as Parameters<typeof createRelayedBrowserTab>[0]['link'],
    frame: JSON.stringify({ id: 'r1', method: 'browser.tabCreate', params: { worktree: 'id:w1' } }),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the admission stub never sends.
    socket: {} as unknown as Parameters<typeof createRelayedBrowserTab>[0]['socket'],
    isCurrent: () => true,
    timeoutMs: 1_000
  })
  expect(created).toBe(true)
  expect(call).toHaveBeenCalledWith(
    expect.anything(),
    'browser.tabCreate',
    expect.anything(),
    expect.anything()
  )
  return call.mock.calls[0]?.[3]
}

describe('a relayed browser.tabCreate the desktop makes for its client', () => {
  it('words a host refusal for a paired desktop client as another computer', async () => {
    expect((await tabCreateOptions('runtime'))?.audience).toBe('computer')
  })

  it('keeps a phone’s', async () => {
    expect((await tabCreateOptions())?.audience).toBe('phone')
  })
})

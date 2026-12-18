// The Antigravity preflight's own host calls are worded for the link's client if the WSL host
// refuses them: a paired desktop client is not told "from your phone".
import { describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ verify: vi.fn((..._args: unknown[]) => undefined) }))

vi.mock('./relay-antigravity-generation', () => ({
  verifyRelayedAntigravityGeneration: mocks.verify
}))
vi.mock('./relay-github-authority', () => ({ verifyRelayedGitHubAuthority: () => undefined }))

const { runRelayedRequestPreflight } = await import('./relayed-request-preflight')

async function verifiedAudience(delegatedScope?: 'runtime'): Promise<unknown> {
  mocks.verify.mockClear()
  const request = { id: '1', method: 'git.generateCommitMessage' }
  const args = {
    hosts: {},
    link: {
      phone: { delegatedScope, reply: vi.fn() },
      channels: new Set(),
      replies: { text: () => null, cancel: vi.fn() },
      abortController: new AbortController()
    },
    request,
    outgoing: JSON.stringify(request),
    socket: {},
    host: { environmentId: 'wsl-ubuntu' },
    pendingGeneration: null,
    isCurrent: () => true,
    timeoutMs: 1_000
  }
  await runRelayedRequestPreflight(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a generation's preflight reads only these fields once verification is stubbed.
    args as unknown as Parameters<typeof runRelayedRequestPreflight>[0]
  )
  expect(mocks.verify).toHaveBeenCalledTimes(1)
  return mocks.verify.mock.calls[0]?.[0]
}

describe('a relayed generation’s preflight', () => {
  it('words its host calls for a paired desktop client as another computer', async () => {
    expect(await verifiedAudience('runtime')).toMatchObject({ audience: 'computer' })
  })

  it('keeps a phone’s', async () => {
    expect(await verifiedAudience()).toMatchObject({ audience: 'phone' })
  })
})

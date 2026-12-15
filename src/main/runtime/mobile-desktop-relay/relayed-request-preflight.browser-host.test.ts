// E9: a paired client's poll of a WSL host's status (tagged background) starts no browser-host
// lease there; that lease would hold the host awake for as long as this app runs.
import { expect, it, vi } from 'vitest'
import { runRelayedRequestPreflight } from './relayed-request-preflight'

function preflight(request: { id: string; method: string }, background = false) {
  const prepareBrowserHost = vi.fn(async () => null)
  const args = {
    hosts: {},
    prepareBrowserHost,
    link: {
      phone: { delegatedScope: 'runtime', reply: vi.fn() },
      channels: new Set(),
      replies: { text: () => null, cancel: vi.fn() },
      abortController: new AbortController()
    },
    request,
    background,
    outgoing: JSON.stringify(request),
    socket: {},
    host: { environmentId: 'wsl-ubuntu' },
    pendingGeneration: null,
    isCurrent: () => true,
    timeoutMs: 1_000
  }
  return {
    prepareBrowserHost,
    run: () =>
      runRelayedRequestPreflight(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: status.get's preflight reads only these fields.
        args as unknown as Parameters<typeof runRelayedRequestPreflight>[0]
      )
  }
}

it('prepares the browser host for a person’s status read, never for a background poll', async () => {
  const person = preflight({ id: '1', method: 'status.get' })
  expect(await person.run()).not.toBeNull()
  expect(person.prepareBrowserHost).toHaveBeenCalledTimes(1)

  const poll = preflight({ id: '2', method: 'status.get' }, true)
  expect(await poll.run()).not.toBeNull()
  expect(poll.prepareBrowserHost).not.toHaveBeenCalled()
})

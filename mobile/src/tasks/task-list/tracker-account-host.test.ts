import { describe, expect, it, vi } from 'vitest'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import { MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY } from '../../../../src/shared/remote-runtime/relay/mobile-desktop-relay-contract'
import {
  TrackerAccountDestinationError,
  bindTrackerAccount,
  trackerAccountWriteClient
} from './tracker-account-host'

type Sent = { method: string; executionHost: unknown }
type Tracker = { value: string | undefined | Error }

// A paired desktop whose tracker host the test can change or make unreadable between calls.
function desktop(trackerAccountHost: Tracker) {
  const sent: Sent[] = []
  const reply = (result: unknown): RpcResponse => ({
    id: 'rpc-1',
    ok: true,
    result,
    _meta: { runtimeId: 'runtime-1' }
  })
  const failure = (message: string): RpcResponse => ({
    id: 'rpc-1',
    ok: false,
    error: { code: 'unavailable', message },
    _meta: { runtimeId: 'runtime-1' }
  })
  const client: RpcClient = {
    sendRequest: vi.fn(async (method: string, _params?: unknown, options?: unknown) => {
      sent.push({ method, executionHost: envelopeHost(options) })
      if (method === 'settings.get') {
        const host = trackerAccountHost.value
        if (host instanceof Error) {
          return failure(host.message)
        }
        return reply({ settings: host === undefined ? {} : { trackerAccountHost: host } })
      }
      return reply({ ok: true })
    }),
    subscribe: vi.fn(() => () => {}),
    updateTerminalSubscriptionViewport: vi.fn(),
    getState: () => 'connected',
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => 1,
    onStateChange: () => () => {},
    notifyForeground: vi.fn(),
    close: vi.fn()
  }
  return { client, sent }
}

function envelopeHost(options: unknown): unknown {
  if (typeof options !== 'object' || options === null || !('envelope' in options)) {
    return undefined
  }
  const envelope = options.envelope
  return typeof envelope === 'object' && envelope !== null && 'executionHost' in envelope
    ? envelope.executionHost
    : undefined
}

const CAPS = [MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY]

async function connect(target: RpcClient): Promise<void> {
  await target.sendRequest('jira.connect', { apiToken: 'secret' })
}

describe('trackerAccountWriteClient', () => {
  it('sends the token to the host bound when setup opened, even through a newer client', async () => {
    const tracker: Tracker = { value: 'runtime:server-a' }
    const opened = desktop(tracker)
    const binding = { current: bindTrackerAccount(opened.client, CAPS) }
    const reconnected = desktop(tracker)
    await connect(await trackerAccountWriteClient(binding, reconnected.client))
    expect(reconnected.sent.at(-1)).toEqual({
      method: 'jira.connect',
      executionHost: 'runtime:server-a'
    })
  })

  it('refuses when the destination could not be read as setup opened', async () => {
    const tracker: Tracker = { value: new Error('settings unavailable') }
    const { client, sent } = desktop(tracker)
    const binding = { current: bindTrackerAccount(client, CAPS) }
    tracker.value = 'runtime:server-a'
    await expect(trackerAccountWriteClient(binding, client)).rejects.toThrow(
      TrackerAccountDestinationError
    )
    expect(sent.some((call) => call.method === 'jira.connect')).toBe(false)
  })

  it('refuses when the tracker host changed during setup', async () => {
    const tracker: Tracker = { value: 'runtime:server-a' }
    const { client, sent } = desktop(tracker)
    const binding = { current: bindTrackerAccount(client, CAPS) }
    tracker.value = 'local'
    await expect(trackerAccountWriteClient(binding, client)).rejects.toThrow(
      TrackerAccountDestinationError
    )
    expect(sent.some((call) => call.method === 'jira.connect')).toBe(false)
  })

  it('refuses when the destination cannot be re-read, then sends once it reads again', async () => {
    const tracker: Tracker = { value: 'local' }
    const { client, sent } = desktop(tracker)
    const binding = { current: bindTrackerAccount(client, CAPS) }
    tracker.value = new Error('settings unavailable')
    await expect(trackerAccountWriteClient(binding, client)).rejects.toThrow(
      TrackerAccountDestinationError
    )
    tracker.value = 'local'
    await connect(await trackerAccountWriteClient(binding, client))
    expect(sent.at(-1)).toEqual({ method: 'jira.connect', executionHost: 'local' })
  })

  it('lets trying again in the same sheet confirm the new destination after a refusal', async () => {
    const tracker: Tracker = { value: 'runtime:server-a' }
    const { client, sent } = desktop(tracker)
    const binding = { current: bindTrackerAccount(client, CAPS) }
    tracker.value = 'local'
    await expect(trackerAccountWriteClient(binding, client)).rejects.toThrow(
      TrackerAccountDestinationError
    )
    await connect(await trackerAccountWriteClient(binding, client))
    expect(sent.at(-1)).toEqual({ method: 'jira.connect', executionHost: 'local' })
  })

  it('lets an older phone app that cannot tag a host send untagged once the destination is confirmed', async () => {
    const tracker: Tracker = { value: 'runtime:server-a' }
    const { client, sent } = desktop(tracker)
    const oldApp: RpcClient = { ...client, carriesRpcEnvelope: () => false }
    await connect(
      await trackerAccountWriteClient({ current: bindTrackerAccount(oldApp, CAPS) }, oldApp)
    )
    expect(sent.at(-1)).toEqual({ method: 'jira.connect', executionHost: undefined })
  })

  it('lets a desktop that predates per-host tracker accounts store the account itself', async () => {
    const tracker: Tracker = { value: undefined }
    const { client, sent } = desktop(tracker)
    await connect(
      await trackerAccountWriteClient({ current: bindTrackerAccount(client, CAPS) }, client)
    )
    expect(sent.at(-1)).toEqual({ method: 'jira.connect', executionHost: undefined })
  })
})

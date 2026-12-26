import { closeHiddenTrackerSetup } from './tracker-setup-visibility'
import { describe, expect, it, vi } from 'vitest'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import { MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY } from '../../../../src/shared/remote-runtime/relay/mobile-desktop-relay-contract'
import {
  TrackerAccountDestinationError,
  bindTrackerAccount,
  readTrackerAccountDestination,
  isCurrentTrackerTarget,
  trackerAccountWriteClient,
  type TrackerAccountBinding
} from './tracker-account-host'

type Sent = { method: string; executionHost: unknown }
type Tracker = { value: string | undefined | Error; pauseSettings?: Promise<void> }

// A paired desktop whose tracker host the test can change, pause, or make unreadable between calls.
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
        if (trackerAccountHost.pauseSettings) {
          await trackerAccountHost.pauseSettings
        }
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
  it('discards the draft and rejects a pending write only for the hidden tracker', async () => {
    const tracker: Tracker = { value: 'local' }
    const { client, sent } = desktop(tracker)
    const bound = bindTrackerAccount(client, CAPS)
    await bound.destination
    let draft = 'pending'
    const setup = {
      linearAccountBindingRef: { current: bound },
      jiraAccountBindingRef: { current: bound },
      setShowLinearConnect: () => undefined,
      setLinearApiKeyDraft: (next) => {
        draft = typeof next === 'function' ? next(draft) : next
      },
      setLinearConnectState: () => undefined,
      setLinearConnectError: () => undefined,
      setShowJiraConnect: () => undefined
    } satisfies Parameters<typeof closeHiddenTrackerSetup>[1]
    closeHiddenTrackerSetup({ linearIntegrationVisible: true }, setup)
    expect(setup.linearAccountBindingRef.current).toBe(bound)
    expect(draft).toBe('pending')

    let release!: () => void
    tracker.pauseSettings = new Promise<void>((resolve) => {
      release = resolve
    })
    const pending = trackerAccountWriteClient(setup.linearAccountBindingRef, client).then(
      (target) => target.sendRequest('linear.connect')
    )
    await Promise.resolve()
    closeHiddenTrackerSetup({ linearIntegrationVisible: false }, setup)
    release()
    await expect(pending).rejects.toMatchObject({ reason: 'changed', requiresReopen: true })
    expect(sent.some((call) => call.method === 'linear.connect')).toBe(false)
    expect(setup.linearAccountBindingRef.current).toBeNull()
    expect(draft).toBe('')
    expect(setup.jiraAccountBindingRef.current).toBe(bound)
  })

  it.each(['jira.connect', 'linear.connect', 'linear.selectWorkspace'])(
    'refuses %s when an unrelated pending settings read predates the switch',
    async (method) => {
      const tracker: Tracker = { value: 'local' }
      const { client, sent } = desktop(tracker)
      const binding = { current: bindTrackerAccount(client, CAPS) }
      await binding.current.destination
      let release!: () => void
      tracker.pauseSettings = new Promise<void>((resolve) => {
        release = resolve
      })
      const earlier = readTrackerAccountDestination(client)
      tracker.value = 'runtime:server-b'
      delete tracker.pauseSettings
      const write = trackerAccountWriteClient(binding, client).then((target) =>
        target.sendRequest(method)
      )
      await Promise.resolve()
      release()
      await expect(earlier).resolves.toEqual({ kind: 'host', host: 'local' })
      await expect(write).rejects.toMatchObject({ reason: 'changed' })
      expect(sent.filter((call) => call.method !== 'settings.get')).toEqual([])
    }
  )

  it.each([
    null,
    false,
    [],
    'invalid',
    { trackerAccountHost: 'ssh:server' },
    { trackerAccountHost: ' local ' }
  ])('does not treat invalid settings %j as a legacy desktop', async (settings) => {
    const { client } = desktop({ value: undefined })
    client.sendRequest = async () => ({
      id: '1',
      ok: true,
      result: { settings },
      _meta: { runtimeId: 'one' }
    })
    await expect(readTrackerAccountDestination(client)).resolves.toMatchObject({
      kind: 'unconfirmed'
    })
  })

  it('retires an open binding when the desktop switches to an unsupported route', async () => {
    const tracker: Tracker = { value: 'local' }
    const { client } = desktop(tracker)
    const binding = { current: bindTrackerAccount(client, CAPS) }
    await binding.current.destination
    tracker.value = 'ssh:server'
    await expect(trackerAccountWriteClient(binding, client)).rejects.toMatchObject({
      reason: 'changed',
      requiresReopen: true
    })
  })

  it('keeps a saved server status out of browsing after the active destination moves', async () => {
    const tracker: Tracker = { value: 'runtime:server-a' }
    const { client } = desktop(tracker)
    const target = await trackerAccountWriteClient(
      { current: bindTrackerAccount(client, CAPS) },
      client
    )
    expect(await isCurrentTrackerTarget(client, target)).toBe(true)
    tracker.value = new Error('Offline')
    await expect(isCurrentTrackerTarget(client, target)).rejects.toThrow(
      TrackerAccountDestinationError
    )
    tracker.value = 'local'
    expect(await isCurrentTrackerTarget(client, target)).toBe(false)
  })

  it('sends the token to the host bound when setup opened, even through a newer client on the same paired host', async () => {
    const tracker: Tracker = { value: 'runtime:server-a' }
    const opened = desktop(tracker)
    const binding = { current: bindTrackerAccount(opened.client, CAPS, 'desktop-a') }
    const reconnected = desktop(tracker)
    await connect(
      await trackerAccountWriteClient(binding, reconnected.client, {
        pairedHostId: 'desktop-a',
        hostCapabilities: CAPS
      })
    )
    expect(reconnected.sent.at(-1)).toEqual({
      method: 'jira.connect',
      executionHost: 'runtime:server-a'
    })
  })

  it('stays tied to the originally confirmed host after a tracker-host change until setup explicitly rebinds', async () => {
    const tracker: Tracker = { value: 'runtime:server-a' }
    const { client, sent } = desktop(tracker)
    const binding = { current: bindTrackerAccount(client, CAPS, 'desktop-a') }
    tracker.value = 'local'

    await expect(
      trackerAccountWriteClient(binding, client, { pairedHostId: 'desktop-a' })
    ).rejects.toMatchObject({
      reason: 'changed',
      requiresReopen: true
    })
    // A second submit on the same stale binding must still refuse instead of silently accepting local.
    await expect(
      trackerAccountWriteClient(binding, client, { pairedHostId: 'desktop-a' })
    ).rejects.toMatchObject({
      reason: 'changed',
      requiresReopen: true
    })
    expect(sent.some((call) => call.method === 'jira.connect')).toBe(false)

    // Only explicit renewed binding after reopening setup accepts the new destination.
    binding.current = bindTrackerAccount(client, CAPS, 'desktop-a')
    await connect(
      await trackerAccountWriteClient(binding, client, {
        pairedHostId: 'desktop-a',
        hostCapabilities: CAPS
      })
    )
    expect(sent.at(-1)).toEqual({ method: 'jira.connect', executionHost: 'local' })
  })

  it('refuses across paired desktops even when both report local or legacy', async () => {
    const desktopA = desktop({ value: 'local' })
    const desktopB = desktop({ value: 'local' })
    const binding = { current: bindTrackerAccount(desktopA.client, CAPS, 'desktop-a') }
    await expect(
      trackerAccountWriteClient(binding, desktopB.client, { pairedHostId: 'desktop-b' })
    ).rejects.toMatchObject({
      reason: 'changed',
      requiresReopen: true
    })
    expect(desktopB.sent).toEqual([])
  })

  it('fails closed instead of falling back to an untagged desktop client when relay capability is absent', async () => {
    const tracker: Tracker = { value: 'runtime:server-a' }
    const { client, sent } = desktop(tracker)
    const binding = { current: bindTrackerAccount(client, CAPS, 'desktop-a') }
    await expect(
      trackerAccountWriteClient(binding, client, {
        pairedHostId: 'desktop-a',
        hostCapabilities: []
      })
    ).rejects.toThrow(TrackerAccountDestinationError)
    expect(sent.some((call) => call.method === 'jira.connect')).toBe(false)
  })

  it('refuses when the binding is cleared while settings verification is in flight', async () => {
    let releaseSettings!: () => void
    const tracker: Tracker = { value: 'runtime:server-a' }
    const { client } = desktop(tracker)
    const binding: { current: TrackerAccountBinding | null } = {
      current: bindTrackerAccount(client, CAPS, 'desktop-a')
    }
    await binding.current!.destination
    tracker.pauseSettings = new Promise<void>((resolve) => {
      releaseSettings = resolve
    })
    const pending = trackerAccountWriteClient(binding, client, {
      pairedHostId: 'desktop-a',
      hostCapabilities: CAPS
    })
    binding.current = null
    releaseSettings()
    await expect(pending).rejects.toMatchObject({ reason: 'changed', requiresReopen: true })
  })

  it.each(['local', 'runtime:server-a'] as const)(
    'refuses %s writes on an older shell that cannot carry the RPC executionHost envelope',
    async (host) => {
      const tracker: Tracker = { value: host }
      const { client, sent } = desktop(tracker)
      const oldApp: RpcClient = { ...client, carriesRpcEnvelope: () => false }
      const binding = { current: bindTrackerAccount(oldApp, CAPS, 'desktop-a') }
      await expect(
        trackerAccountWriteClient(binding, oldApp, {
          pairedHostId: 'desktop-a',
          hostCapabilities: CAPS
        })
      ).rejects.toMatchObject({ reason: 'unconfirmed', requiresReopen: false })
      expect(sent.some((call) => call.method === 'jira.connect')).toBe(false)
    }
  )
})

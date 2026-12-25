// E9: a request its client tagged a poll (a catalog load, a status sync) opens its link without
// waking a WSL host Orca stopped idle; a person's own request through the same relay still may.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MobileDesktopRelay } from './mobile-desktop-relay'
import type { MobileDesktopRelayHosts } from './mobile-desktop-relay-hosts'
import type { RelayedPhone } from './mobile-desktop-relay-link'
import { RelayedPhoneServers } from './relayed-phone-servers'

const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function relayWithResolve(resolveImpl?: MobileDesktopRelayHosts['resolve']) {
  const dir = mkdtempSync(join(tmpdir(), 'orca-relay-background-open-'))
  dirs.push(dir)
  // No host: only how the link asked to prepare it matters here.
  const resolve = vi.fn<MobileDesktopRelayHosts['resolve']>(resolveImpl ?? (async () => null))
  const hosts: MobileDesktopRelayHosts = {
    list: () => ({
      environments: [],
      statusByEnvironmentId: new Map(),
      sshTargetLabels: new Map(),
      sshConnectionStates: new Map()
    }),
    resolve,
    call: async () => ({ id: 'x', ok: true, result: {}, _meta: { runtimeId: 'rt-1' } }),
    hostsBrowserPage: () => false,
    onEnvironmentRetired: () => () => {},
    onStatusChanged: () => () => {},
    watchChanges: () => ({ close: () => {}, current: () => true })
  }
  const relay = new MobileDesktopRelay({
    hosts,
    listPhones: () => [],
    relayedPhoneServers: new RelayedPhoneServers(dir),
    allocateStreamId: () => 1,
    nativeChatDefault: () => false,
    sourceControlAiSettings: () => ({ sourceControlAi: undefined }),
    phoneConnectionMode: () => 'automatic'
  })
  const replies: string[] = []
  const client: RelayedPhone = {
    delegatedScope: 'runtime',
    connectionId: 'mac-1',
    deviceId: 'mac',
    deviceToken: 'd'.repeat(48),
    clientCapabilities: () => [],
    reply: (frame) => void replies.push(frame),
    sendBinary: () => true
  }
  return { relay, resolve, client, replies }
}

describe('a relayed request opening a link to a WSL host', () => {
  it('asks a phone’s refusal worded for the phone, and a desktop client’s for a computer', async () => {
    const { relay, resolve, client, replies } = relayWithResolve()
    const request = { id: 'r1', method: 'worktree.activate' }
    const phone = {
      ...client,
      delegatedScope: undefined,
      connectionId: 'phone-1',
      deviceId: 'phone'
    }
    await relay.forward(phone, 'wsl-1', request, JSON.stringify(request))
    await relay.forward(client, 'wsl-2', request, JSON.stringify(request))
    await vi.waitFor(() => expect(replies).toHaveLength(2))
    expect(resolve).toHaveBeenCalledWith(
      'wsl-1',
      'worktree.activate',
      expect.any(AbortSignal),
      false,
      'phone'
    )
    expect(resolve).toHaveBeenCalledWith(
      'wsl-2',
      'worktree.activate',
      expect.any(AbortSignal),
      false,
      'computer'
    )
    relay.dispose()
  })

  it('asks the host prepared without a wake when its client tagged it a poll', async () => {
    const { relay, resolve, client, replies } = relayWithResolve()
    const request = { id: 'r1', method: 'repo.list', idlePassive: true }
    await relay.forward(client, 'wsl-1', request, JSON.stringify(request))
    await vi.waitFor(() => expect(replies).toHaveLength(1))
    expect(resolve).toHaveBeenCalledWith(
      'wsl-1',
      'repo.list',
      expect.any(AbortSignal),
      true,
      'computer'
    )
    relay.dispose()
  })

  it('leaves a person’s untagged request free to wake it', async () => {
    const { relay, resolve, client, replies } = relayWithResolve()
    const request = { id: 'r1', method: 'worktree.activate' }
    await relay.forward(client, 'wsl-1', request, JSON.stringify(request))
    await vi.waitFor(() => expect(replies).toHaveLength(1))
    expect(resolve).toHaveBeenCalledWith(
      'wsl-1',
      'worktree.activate',
      expect.any(AbortSignal),
      false,
      'computer'
    )
    relay.dispose()
  })

  it('never lets a person’s call join a link still opening for a poll', async () => {
    // The poll's open waits on its host (asleep on this machine, it will be refused, not woken).
    const pollOpen = Promise.withResolvers<null>()
    const { relay, resolve, client, replies } = relayWithResolve(
      async (_id, _method, _signal, bg) => (bg ? pollOpen.promise : null)
    )
    const poll = { id: 'poll', method: 'repo.list', idlePassive: true }
    await relay.forward(client, 'wsl-1', poll, JSON.stringify(poll))
    const call = { id: 'call', method: 'worktree.activate' }
    await relay.forward(client, 'wsl-1', call, JSON.stringify(call))
    // The person's call opened its own link, prepared as a call that may wake the host.
    expect(resolve).toHaveBeenLastCalledWith(
      'wsl-1',
      'worktree.activate',
      expect.any(AbortSignal),
      false,
      'computer'
    )
    pollOpen.resolve(null)
    await vi.waitFor(() => expect(replies.length).toBeGreaterThanOrEqual(2))
    relay.dispose()
  })

  it.each([undefined, true])(
    'asks again for a person’s call that joined a refused feed (feed tagged: %s)',
    async (feedTag) => {
      const untagged = Promise.withResolvers<null>()
      const { relay, resolve, client, replies } = relayWithResolve(
        async (_id, _method, _signal, _background, _audience, personAsked) =>
          personAsked ? null : untagged.promise
      )
      const timer = { id: 'timer', method: 'runtime.clientEvents.subscribe', personAsked: feedTag }
      await relay.forward(client, 'wsl-1', timer, JSON.stringify(timer))
      const call = { id: 'call', method: 'repo.list', personAsked: true }
      await relay.forward(client, 'wsl-1', call, JSON.stringify(call))
      untagged.reject(new Error('The host is down.'))
      await vi.waitFor(() => expect(replies).toHaveLength(2))
      expect(resolve.mock.calls.map((args) => [args[1], args[5]])).toEqual([
        ['runtime.clientEvents.subscribe', undefined],
        ['repo.list', true]
      ])
      relay.dispose()
    }
  )

  it('lets a second poll join a link still opening for the first, without ending it', async () => {
    const pollOpen = Promise.withResolvers<null>()
    const { relay, resolve, client, replies } = relayWithResolve(async () => pollOpen.promise)
    const first = { id: 'poll-1', method: 'repo.list', idlePassive: true }
    await relay.forward(client, 'wsl-1', first, JSON.stringify(first))
    const second = { id: 'poll-2', method: 'worktree.list', idlePassive: true }
    await relay.forward(client, 'wsl-1', second, JSON.stringify(second))
    // One opening serves both polls; the first poll's is neither ended nor opened twice.
    expect(resolve).toHaveBeenCalledOnce()
    expect(replies).toEqual([])
    pollOpen.resolve(null)
    await vi.waitFor(() => expect(replies).toHaveLength(2))
    expect(resolve).toHaveBeenCalledOnce()
    relay.dispose()
  })
})

describe('how long a link’s open waits on a waking WSL host', () => {
  // The host's wake (a distro boot plus Orca's start) takes 20-25 s; here it ends after 30 s.
  async function openWhileWaking(
    request: { id: string; method: string; idlePassive?: boolean },
    scope: RelayedPhone['delegatedScope']
  ): Promise<{ at30s: string[]; afterWake: string[] }> {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    try {
      const wake = Promise.withResolvers<null>()
      const { relay, client, replies } = relayWithResolve(() => wake.promise)
      const messages = () => replies.map((frame) => JSON.parse(frame).error.message)
      await relay.forward(
        { ...client, delegatedScope: scope },
        'wsl-1',
        request,
        JSON.stringify(request)
      )
      await vi.advanceTimersByTimeAsync(30_000)
      const at30s = messages()
      wake.resolve(null)
      await vi.waitFor(() => expect(replies).toHaveLength(1))
      const afterWake = messages()
      relay.dispose()
      return { at30s, afterWake }
    } finally {
      vi.useRealTimers()
    }
  }

  it('waits through the wake for a paired desktop’s own call', async () => {
    const { at30s, afterWake } = await openWhileWaking(
      { id: 'r1', method: 'status.get' },
      'runtime'
    )
    expect(at30s).toEqual([])
    // The wake finished and the open went on (this test's host is not configured, so it says so).
    expect(afterWake).toEqual(['The server is not configured on this computer.'])
  })

  it('keeps a phone’s deadline, and a poll’s', async () => {
    const phone = await openWhileWaking({ id: 'r1', method: 'status.get' }, undefined)
    const poll = await openWhileWaking(
      { id: 'r1', method: 'status.get', idlePassive: true },
      'runtime'
    )
    expect(phone.at30s).toEqual(['The server did not answer in time.'])
    expect(poll.at30s).toEqual(['The server did not answer in time.'])
  })
})

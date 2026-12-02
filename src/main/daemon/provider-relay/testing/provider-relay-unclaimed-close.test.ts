import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ManagedProviderProcess } from '../../../provider-process/managed-provider-process'
import { ProviderRelay } from '../provider-relay'
import { ProviderRelayHost, SPAWN_PREPARE_DEADLINE_MS } from '../provider-relay-host'

function fakeManaged() {
  const stdout = new PassThrough()
  const stdin = new PassThrough()
  let onExit: (exit: { code: number; signal: null; processless: boolean }) => void = () => {}
  const close = vi.fn(async () => ({ root: 'exited', tree: null }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ProviderRelay reads only these members of the managed process.
  const managed = {
    child: { stdout, stdin, pid: 4242 },
    onExit: (listener: typeof onExit) => {
      onExit = listener
    },
    stderrTail: () => '',
    close
  } as unknown as ManagedProviderProcess
  return {
    managed,
    close,
    exit: () => onExit({ code: 0, signal: null, processless: false })
  }
}

describe('provider relay unclaimed close guard', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'relay-unclaimed-'))
  })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('closes an unclaimed relay but refuses unclaimed-only close once ever attached', async () => {
    const first = fakeManaged()
    const unclaimedRelay = new ProviderRelay({
      relayId: 'r-unclaimed',
      chatKey: 'chat-1',
      managed: first.managed,
      spoolPath: join(dir, 'r-unclaimed.ndjson'),
      onSettled: () => {},
      onDetached: () => {}
    })
    await unclaimedRelay.close(undefined, true)
    expect(first.close).toHaveBeenCalledTimes(1)
    await unclaimedRelay.dispose()

    const second = fakeManaged()
    const claimedRelay = new ProviderRelay({
      relayId: 'r-claimed',
      chatKey: 'chat-2',
      managed: second.managed,
      spoolPath: join(dir, 'r-claimed.ndjson'),
      onSettled: () => {},
      onDetached: () => {}
    })
    await claimedRelay.attach('app-1', { socket: new PassThrough() }, 0)
    await claimedRelay.close(undefined, true)
    expect(second.close).toHaveBeenCalledTimes(0)

    await claimedRelay.detach('app-1')
    await claimedRelay.close(undefined, true)
    expect(second.close).toHaveBeenCalledTimes(0)

    await claimedRelay.close()
    expect(second.close).toHaveBeenCalledTimes(1)
    await claimedRelay.dispose()
  })

  it('refuses a spawn without starting a child if prepare() exceeds SPAWN_PREPARE_DEADLINE_MS', async () => {
    const spawnSpy = vi.fn()
    const nowSpy = vi.spyOn(performance, 'now')
    let clock = 1000
    nowSpy.mockImplementation(() => clock)
    const host = new ProviderRelayHost({
      runtimeDir: dir,
      appVersion: '1.0.0',
      entryPath: null,
      daemonInstance: 'daemon-deadline-1',
      platform: 'darwin',
      acceptsWork: () => true,
      onLiveCountChanged: () => {},
      log: () => {},
      prepareDirectory: async () => {
        clock += SPAWN_PREPARE_DEADLINE_MS + 1
        return {
          directory: dir,
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: spawnSpy must never be called past deadline.
          spawn: spawnSpy as unknown as never,
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reaper is unused when spawn is refused.
          reaper: vi.fn() as unknown as never
        }
      }
    })
    try {
      const result = await host.spawn(
        {
          command: 'agent',
          args: [],
          cwd: dir,
          env: {},
          ownerExecutable: '/usr/local/bin/orca-provider-exec'
        },
        'slow-prepare-chat'
      )
      expect(result).toEqual({ refused: 'unavailable' })
      expect(spawnSpy).not.toHaveBeenCalled()
    } finally {
      nowSpy.mockRestore()
      await host.dispose()
    }
  })

  it('ProviderRelayHost.close(unclaimed=true) preserves a claimed exited relay with unread output', async () => {
    const exitRef: {
      fn: ((exit: { code: number | null; signal: string | null }) => void) | null
    } = { fn: null }
    const host = new ProviderRelayHost({
      runtimeDir: dir,
      appVersion: '1.0.0',
      entryPath: null,
      daemonInstance: 'daemon-unclaimed-exited',
      platform: 'darwin',
      acceptsWork: () => true,
      onLiveCountChanged: () => {},
      log: () => {},
      prepareDirectory: async () => ({
        directory: dir,
        spawn: () => {
          const { managed } = fakeManaged()
          Object.assign(managed.child, { on: () => {} })
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fake onExit captures the exit listener for this test
          managed.onExit = ((
            cb: (exit: { code: number | null; signal: string | null }) => void
          ) => {
            exitRef.fn = cb
            return () => {}
          }) as never
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fake managed process implements members read by ProviderRelay
          return managed as unknown as never
        },
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fake reaper implements terminate
        reaper: (() => ({ terminate: async () => ({ root: 'exited', survivors: [] }) })) as never
      })
    })
    try {
      const spawned = await host.spawn(
        {
          command: 'agent',
          args: [],
          cwd: dir,
          env: {},
          ownerExecutable: '/usr/local/bin/orca-provider-exec'
        },
        'claimed-exited-chat'
      )
      expect('relayId' in spawned).toBe(true)
      const relayId = 'relayId' in spawned ? spawned.relayId : ''
      const { EventEmitter } = await import('node:events')
      const stream = {
        socket: Object.assign(new EventEmitter(), { write: () => true, destroyed: false }),
        framing: 'ndjson' as const
      }
      // Attach to claim the relay, then detach and emit exit.
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fake stream implements socket.write and framing
      await host.attach('client-1', stream as never, relayId, 0)
      await host.detach('client-1', relayId)
      exitRef.fn?.({ code: 0, signal: null })

      // An unclaimed-only close must not remove the claimed relay from host.list().
      await host.close(relayId, undefined, true)
      expect(host.list([relayId]).relays.map((r) => r.relayId)).toEqual([relayId])

      // A normal close removes it.
      await host.close(relayId, undefined, false)
      expect(host.list([relayId]).relays).toEqual([])
    } finally {
      await host.dispose()
    }
  })
})

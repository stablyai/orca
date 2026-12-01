import { describe, expect, it, vi } from 'vitest'
import {
  EMPTY_RELAY_ATTACH,
  fakeProviderRelayChannel
} from './fake-provider-relay-channel.test-fixture'
import { RelayedProviderChild } from './relayed-provider-child'
import { relayedManagedProcess } from './relayed-managed-process'
import type { CodexSharedServer } from '../codex/app-server/shared-servers/codex-shared-server'
import { stopUnopenedKeptCodexChat } from '../codex/app-server/shared-servers/codex-shared-server-writer-stop'

const policy = () => ({ idleStopMs: null, markers: [] })

describe('relayedManagedProcess close tree proof', () => {
  it('still calls child.close() after observed root exit, never fabricates tree exited, and fails closed in unopened delete', async () => {
    const closeResponses: Record<string, unknown>[] = [{ closed: false }, { closed: true }]
    const closeCalls: string[] = []
    const relay = fakeProviderRelayChannel({
      attach: async () => EMPTY_RELAY_ATTACH,
      close: async (relayId) => {
        closeCalls.push(relayId)
        return closeResponses.shift() ?? { closed: false }
      }
    })
    const child = new RelayedProviderChild({
      channel: relay.channel,
      relayId: 'relay-exited-unproven',
      pid: 4242,
      policy
    })
    await child.start(0)
    const managed = relayedManagedProcess(child)

    // Root exits before close() is called.
    relay.sink().exit({ code: 0, signal: null })
    await managed.exitPromise
    expect(managed.rootVerdict).toBe('exited')

    // First close: daemon reports tree teardown unproven -> must call channel.close and fail closed.
    const unproven = await managed.close()
    expect(closeCalls).toEqual(['relay-exited-unproven'])
    expect(unproven).toEqual({ root: 'exited', tree: 'unverifiable' })
    expect(managed.lastCloseResult).toEqual({ root: 'exited', tree: 'unverifiable' })

    // Shared-server exited guard (afterReap + workloadVerdict) must fail closed on unproven relay tree.
    const partEnded = vi.fn()
    const rawExitedServer = {
      exited: true,
      afterReap: async () => {
        await managed.close()
      },
      workloadVerdict: () => managed.lastCloseResult?.tree ?? 'unverifiable',
      keep: { partEnded }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: runUnopenedKeptDelete reads only these members when server.exited is true.
    const exitedServer = rawExitedServer as unknown as CodexSharedServer

    // Re-queue an unproven response so afterReap() observes unproven daemon tree teardown.
    closeResponses.unshift({ closed: false })
    const denied = await stopUnopenedKeptCodexChat(exitedServer, {
      sessionId: 'chat-exited-relayed',
      workload: 'w1',
      rootThreadIds: ['thread-1']
    })
    expect(denied).toBe(false)
    expect(partEnded).not.toHaveBeenCalled()
    expect(closeCalls).toEqual(['relay-exited-unproven', 'relay-exited-unproven'])

    // Subsequent close proves daemon tree exit -> afterReap() + workloadVerdict() now succeeds.
    const allowed = await stopUnopenedKeptCodexChat(exitedServer, {
      sessionId: 'chat-exited-relayed',
      workload: 'w1',
      rootThreadIds: ['thread-1']
    })
    expect(allowed).toBe(true)
    expect(partEnded).toHaveBeenCalledWith('chat-exited-relayed', 'w1')
    expect(managed.lastCloseResult).toEqual({ root: 'exited', tree: 'exited' })
  })
})

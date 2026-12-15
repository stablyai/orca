import * as relays from '../../provider-relay/app-provider-relays'
import { relayedManagedProcess } from '../../provider-relay/relayed-managed-process'
import { openKeptClaudeAgentConnection } from './claude-kept-agent-connection'
import { CLAUDE_STRUCTURED_BASE_OPTIONS } from '../structured/launch/claude-structured-launch-resolution'
import {
  createClaudeUserMessageQueue,
  claudeUserMessageWasProvablyUnwritten
} from '../sdk-transport/claude-agent-sdk-user-message-queue'
import { once } from 'node:events'
import { expect, it, vi } from 'vitest'
import {
  EMPTY_RELAY_ATTACH,
  fakeProviderRelayChannel
} from '../../provider-relay/fake-provider-relay-channel.test-fixture'
import { RelayedProviderChild } from '../../provider-relay/relayed-provider-child'
import { ClaudeRelaySpawnStandIn } from './claude-relay-spawn-stand-in'

// The chat's connection learns its input broke only from the bound child's own stdin.
it('a write the relayed agent never got is reported on that agent’s own input', async () => {
  const timedOut = new Error('Request timed out: relayWrite')
  const relay = fakeProviderRelayChannel({
    attach: async () => EMPTY_RELAY_ATTACH,
    write: async () => {
      throw timedOut
    }
  })
  const child = new RelayedProviderChild({
    channel: relay.channel,
    relayId: 'r',
    pid: 42,
    policy: () => ({ idleStopMs: null, markers: [] })
  })
  await child.start(0)
  const standIn = new ClaudeRelaySpawnStandIn()
  standIn.stdin.on('error', () => {})
  standIn.bind(child)
  const reported = once(child.stdin, 'error')

  standIn.stdin.write('{"type":"user"}\n')

  await expect(reported).resolves.toEqual([timedOut])
})

it.each(['natural exit', 'intentional close'])(
  'a relay only allows replacement after a fault or natural exit: %s',
  async (cause) => {
    const relay = fakeProviderRelayChannel({
      attach: async () => EMPTY_RELAY_ATTACH,
      write: async () => {
        throw new Error('relay closed')
      }
    })
    const child = new RelayedProviderChild({
      channel: relay.channel,
      relayId: 'r',
      pid: 42,
      policy: () => ({ idleStopMs: null, markers: [] })
    })
    await child.start(0)
    const managed = relayedManagedProcess(child)
    managed.closeWriter = async () => ({ root: 'live', tree: null })
    const launch = vi
      .spyOn(relays, 'launchRelayedProviderProcess')
      .mockResolvedValueOnce({ child, managed, reattached: true })
    try {
      const connection = await openKeptClaudeAgentConnection('chat', {
        pathToClaudeCodeExecutable: 'claude',
        cwd: process.cwd(),
        options: CLAUDE_STRUCTURED_BASE_OPTIONS
      })
      if (!connection) {
        throw new Error('relay missing')
      }
      if (cause === 'natural exit') {
        relay.sink().exit({ code: 0, signal: null })
        await connection.exited
        await (connection.closeAfterExit?.() ?? connection.close())
        await expect(connection.send({ type: 'user' })).rejects.toSatisfy(
          claudeUserMessageWasProvablyUnwritten
        )
        expect(connection.faulted).toBe(true)
        return
      }
      await expect(connection.send({ type: 'user' })).rejects.toSatisfy(
        claudeUserMessageWasProvablyUnwritten
      )
      expect(connection.faulted).toBe(true)
      expect(await connection.close()).toBe(false)
      expect(connection.faulted).toBe(false)
    } finally {
      launch.mockRestore()
      relay.sink().exit({ code: 0, signal: null })
    }
  }
)

it('withdrawal proves an already armed frame never reached the writer', async () => {
  const queue = createClaudeUserMessageQueue()
  const stop = new AbortController()
  const message = {
    type: 'user',
    message: { role: 'user', content: 'hello' },
    parent_tool_use_id: null,
    session_id: 'session'
  } as const
  const withdrawn = queue.push(message, undefined, stop.signal)
  stop.abort()
  await expect(withdrawn).rejects.toSatisfy(claudeUserMessageWasProvablyUnwritten)
  await expect(queue.push(message, undefined, stop.signal)).rejects.toSatisfy(
    claudeUserMessageWasProvablyUnwritten
  )
})

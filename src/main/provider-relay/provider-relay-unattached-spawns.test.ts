import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { afterEach, expect, it } from 'vitest'
import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import type { ProviderRelayInfo } from '../daemon/protocol/daemon-provider-relay-protocol'
import type { DaemonEndpointIdentity } from '../daemon/protocol/daemon-hello-protocol'
import { ProviderRelayChannel } from './provider-relay-channel'
import { KeptProviderRelayUnreachableError } from './provider-relay-kept-rebind'
import {
  endUnattachedProviderRelaySpawn,
  settleUnattachedProviderRelaySpawn,
  settleUnclaimedProviderRelaySpawns
} from './provider-relay-unattached-spawns'

// An agent the daemon spawned whose first attach failed holds its chat until proven gone, so the
// caller never starts a second agent beside one that may still run.

const CHAT = 'chat-whose-first-attach-failed'
const children: ReturnType<typeof spawn>[] = []
afterEach(() => {
  children.splice(0).forEach((child) => child.kill('SIGKILL'))
})

async function deadPid(): Promise<number> {
  const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' })
  await once(child, 'exit')
  return child.pid!
}

function livePid(): number {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
  children.push(child)
  return child.pid!
}

function daemon(state: {
  instance: string
  pid: number
  listed: () => ProviderRelayInfo[]
  closeFails?: boolean
}) {
  const requests: string[] = []
  const identity = () => ({ pid: state.pid, startedAtMs: 1, launchNonce: state.instance })
  const client = {
    // A disconnect clears the identity until the next hello.
    getDaemonIdentity: () => (state.instance ? identity() : null),
    ensureConnectedWithin: async () => {},
    onEvent: () => () => {},
    onDisconnected: () => () => {},
    request: async (type: string) => {
      requests.push(type)
      if (type === 'relayClose' && state.closeFails) {
        throw new Error('relayClose timed out')
      }
      return type === 'relayList' ? { relays: state.listed(), daemonInstance: state.instance } : {}
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the channel calls only these members
  const channel = new ProviderRelayChannel(client as unknown as DaemonClient)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the test's hello carries only the fields the fence reads
  return { channel, requests, identity: identity as () => DaemonEndpointIdentity }
}

const relay = (exit: ProviderRelayInfo['exit']): ProviderRelayInfo => ({
  relayId: 'relay-1',
  chatKey: CHAT,
  agent: 'codex-test',
  pid: 1,
  spawnedAtMs: 1,
  attached: false,
  exit,
  nextSeq: 0,
  ackedSeq: 0,
  pendingCount: 0
})

it('closes the spawned agent and lets the chat start only once its daemon lists it gone', async () => {
  let listed = [relay(null)]
  const state = { instance: 'start-a', pid: process.pid, listed: () => listed, closeFails: true }
  const { channel, requests, identity } = daemon(state)
  const spawned = { relayId: 'relay-1', pid: 1, daemonInstance: 'start-a' }

  await expect(
    endUnattachedProviderRelaySpawn(CHAT, channel, spawned, identity())
  ).rejects.toBeInstanceOf(KeptProviderRelayUnreachableError)
  expect(requests).toEqual(['relayClose', 'relayList'])
  await expect(settleUnattachedProviderRelaySpawn(CHAT)).rejects.toBeInstanceOf(
    KeptProviderRelayUnreachableError
  )

  listed = [relay({ code: 0, signal: null })]
  await settleUnattachedProviderRelaySpawn(CHAT)
  requests.length = 0
  await settleUnattachedProviderRelaySpawn(CHAT)
  expect(requests).toEqual([])

  state.closeFails = false
  listed = []
  await endUnattachedProviderRelaySpawn(CHAT, channel, spawned, identity())
  await settleUnattachedProviderRelaySpawn(CHAT)
})

it('after its daemon start is replaced, holds the chat until its agent is proven gone too', async () => {
  const state = { instance: 'start-a', pid: await deadPid(), listed: () => [relay(null)] }
  const { channel, identity } = daemon(state)
  const spawnedBy = identity()
  const agent = livePid()
  // The daemon dropped during the first attach: the identity read before it is all that's left.
  state.instance = ''
  await expect(
    endUnattachedProviderRelaySpawn(CHAT, channel, { relayId: 'relay-1', pid: agent }, spawnedBy)
  ).rejects.toBeInstanceOf(KeptProviderRelayUnreachableError)

  // The replacing start never knew this relay: its listing proves nothing about the old agent.
  state.instance = 'start-b'
  await expect(settleUnattachedProviderRelaySpawn(CHAT)).rejects.toBeInstanceOf(
    KeptProviderRelayUnreachableError
  )
  const child = children.pop()!
  child.kill('SIGKILL')
  await once(child, 'exit')
  await settleUnattachedProviderRelaySpawn(CHAT)
})

it('before a fresh spawn, ends the chat’s own unclaimed agent an app restart forgot, or refuses', async () => {
  const other = { ...relay(null), relayId: 'relay-other', chatKey: 'another-chat' }
  let listed = [relay(null), other]
  const state = { instance: 'start-a', pid: process.pid, listed: () => listed, closeFails: true }
  const { channel, requests } = daemon(state)

  await expect(
    settleUnclaimedProviderRelaySpawns(CHAT, 'codex-test', channel)
  ).rejects.toBeInstanceOf(KeptProviderRelayUnreachableError)
  expect(requests).toEqual(['relayList', 'relayClose', 'relayList'])
  // The hold outlives the refusal: the next launch must prove it gone first.
  await expect(settleUnattachedProviderRelaySpawn(CHAT)).rejects.toBeInstanceOf(
    KeptProviderRelayUnreachableError
  )

  listed = [other]
  await settleUnattachedProviderRelaySpawn(CHAT)
  await settleUnclaimedProviderRelaySpawns(CHAT, 'codex-test', channel)

  // Another app holds it: never ended from here.
  listed = [{ ...relay(null), attached: true }]
  requests.length = 0
  await expect(
    settleUnclaimedProviderRelaySpawns(CHAT, 'codex-test', channel)
  ).rejects.toBeInstanceOf(KeptProviderRelayUnreachableError)
  expect(requests).toEqual(['relayList'])
  await settleUnclaimedProviderRelaySpawns(CHAT, 'claude-test', channel)
})

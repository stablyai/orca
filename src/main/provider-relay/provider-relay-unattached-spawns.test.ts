import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { afterEach, expect, it } from 'vitest'
import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import type { ProviderRelayInfo } from '../daemon/protocol/daemon-provider-relay-protocol'
import type { DaemonEndpointIdentity } from '../daemon/protocol/daemon-hello-protocol'
import { ProviderRelayChannel } from './provider-relay-channel'
import { KeptProviderRelayUnreachableError } from './provider-relay-kept-rebind'
import { registerReattachableProviderRelayAgent } from './provider-relay-launch-inventory'
import { registerSharedProviderRelayAgent } from './provider-relay-shared-agents'
import {
  endUnattachedProviderRelaySpawn,
  settleUnattachedProviderRelaySpawn
} from './provider-relay-unattached-spawns'

// An agent the daemon spawned whose first attach failed holds its chat until proven gone, so the
// caller never starts a second agent beside one that may still run.

const CHAT = 'chat-whose-first-attach-failed'
const LAUNCH = { chatKey: CHAT, markers: { agent: 'codex-test' } }
const SHARED_LAUNCH = { chatKey: CHAT, markers: { agent: 'codex-shared-test' } }
registerSharedProviderRelayAgent('codex-shared-test', { dropped: () => {} })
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
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60_000)'], { stdio: 'ignore' })
  children.push(child)
  return child.pid!
}

function daemon(state: {
  instance: string
  pid: number
  listed: () => ProviderRelayInfo[]
  closeFails?: boolean
  /** An older daemon: its listing names no start. */
  untagged?: boolean
  /** The client reconnects to this start while the close is out. */
  reconnectOnClose?: string
  closesFinishedRelays?: boolean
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
      if (type === 'relayClose' && state.reconnectOnClose) {
        state.instance = state.reconnectOnClose
      }
      if (type === 'relayClose' && state.closeFails) {
        throw new Error('relayClose timed out')
      }
      if (type !== 'relayList') {
        return {}
      }
      return state.untagged
        ? { relays: state.listed() }
        : {
            relays: state.listed(),
            daemonInstance: state.instance,
            ...(state.closesFinishedRelays ? { closesFinishedRelays: true as const } : {})
          }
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
    endUnattachedProviderRelaySpawn(LAUNCH, channel, spawned, identity())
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
  await endUnattachedProviderRelaySpawn(LAUNCH, channel, spawned, identity())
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
    endUnattachedProviderRelaySpawn(LAUNCH, channel, { relayId: 'relay-1', pid: agent }, spawnedBy)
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

it('a failed shared-agent spawn refuses but holds no chat', async () => {
  const state = { instance: 'start-a', pid: process.pid, listed: () => [relay(null)] }
  const { channel, requests, identity } = daemon(state)
  const spawned = { relayId: 'relay-1', pid: 1, daemonInstance: 'start-a' }
  await expect(
    endUnattachedProviderRelaySpawn(SHARED_LAUNCH, channel, spawned, identity())
  ).rejects.toBeInstanceOf(KeptProviderRelayUnreachableError)
  requests.length = 0
  await settleUnattachedProviderRelaySpawn(CHAT)
  expect(requests).toEqual([])
})

it('an untagged listing from a start the client reconnected to mid-close proves nothing', async () => {
  const state = {
    instance: 'start-a',
    pid: process.pid,
    listed: (): ProviderRelayInfo[] => [],
    untagged: true,
    reconnectOnClose: 'start-b'
  }
  const { channel, identity } = daemon(state)
  const spawned = { relayId: 'relay-1', pid: 1, daemonInstance: 'start-a' }
  await expect(
    endUnattachedProviderRelaySpawn(LAUNCH, channel, spawned, identity())
  ).rejects.toBeInstanceOf(KeptProviderRelayUnreachableError)
})

it('holds an opensEnded unattached spawn while unread output or draining stdout remains, and settles non-opensEnded unproven exits', async () => {
  registerReattachableProviderRelayAgent('acp-unattached-test', {
    provider: 'acp',
    opensEnded: true
  })
  const acpChat = 'chat-opens-ended-unattached'
  const acpLaunch = { chatKey: acpChat, markers: { agent: 'acp-unattached-test' } }
  let listed: ProviderRelayInfo[] = [
    {
      ...relay({ code: 0, signal: null }),
      chatKey: acpChat,
      agent: 'acp-unattached-test',
      nextSeq: 2,
      ackedSeq: 0,
      outputEnded: true
    }
  ]
  const state = {
    instance: 'start-a',
    pid: process.pid,
    listed: () => listed,
    closesFinishedRelays: true
  }
  const { channel, identity } = daemon(state)
  const spawned = { relayId: 'relay-1', pid: 1, daemonInstance: 'start-a' }

  // Unread output on an exited opensEnded relay must not settle or allow direct-launch fallback.
  await expect(
    endUnattachedProviderRelaySpawn(acpLaunch, channel, spawned, identity())
  ).rejects.toBeInstanceOf(KeptProviderRelayUnreachableError)

  // Draining stdout (outputEnded omitted on a closesFinishedRelays daemon) with no unread output yet must also stay unsettled.
  listed = [
    {
      ...relay({ code: 0, signal: null }),
      chatKey: acpChat,
      agent: 'acp-unattached-test',
      nextSeq: 1,
      ackedSeq: 0
    }
  ]
  await expect(settleUnattachedProviderRelaySpawn(acpChat)).rejects.toBeInstanceOf(
    KeptProviderRelayUnreachableError
  )

  // Once stdout has ended and no unread output remains, the opensEnded unattached spawn settles.
  listed = [
    {
      ...relay({ code: 0, signal: null }),
      chatKey: acpChat,
      agent: 'acp-unattached-test',
      nextSeq: 1,
      ackedSeq: 0,
      outputEnded: true
    }
  ]
  await settleUnattachedProviderRelaySpawn(acpChat)

  // Non-opensEnded exited relay with treeCloseUnproven settles as ended.
  listed = [{ ...relay({ code: 0, signal: null }), treeCloseUnproven: true }]
  await endUnattachedProviderRelaySpawn(LAUNCH, channel, spawned, identity())
  await settleUnattachedProviderRelaySpawn(CHAT)
})

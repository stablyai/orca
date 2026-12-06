// #57697 daemon-instance-dead, kept relay: the daemon start that held the kept relay dies while
// the app still holds its row. Where the process proof can never complete on this host,
// settlement must converge from the kept row's recorded exit instead of holding the chat at
// 'unknown' forever. Fixtures (fake managed process, host factory, record helpers) live in
// provider-relay-ended-settlement-fixtures.
import { rm } from 'node:fs/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  KeptProviderRelayUnreachableError,
  installProviderRelayRunGate,
  installProviderRelayRoute,
  launchRelayedProviderProcess,
  providerRelayRunLiveness,
  registerReattachableProviderRelayAgent
} from './app-provider-relays'
import {
  beginProviderRelayRunAsk,
  forgetListedProviderRelayChat,
  forgetProviderRelayRunVerdict,
  keptProviderRelay,
  placeKeptProviderRelay
} from './provider-relay-launch-inventory'
import { providerRelayChannel } from './provider-relay-channel'
import { settleEndedKeptProviderRelay } from './provider-relay-ended-settlement'
import {
  createTestHost,
  endedSettlementHosts,
  endedSettlementTempDirs,
  INSTANCE,
  relayedRecord,
  spawnTestRelay,
  turns
} from './provider-relay-ended-settlement-fixtures'

// #57697: on this host the process probes can never complete their proof (no start-time
// table, a reused pid, or a probe past its deadline), so every probe reports 'unproven'.
vi.mock('./provider-relay-exit-probes', () => ({
  provenGone: () => Promise.resolve(false),
  agentProvenGone: () => Promise.resolve(false),
  cancelProviderRelayExitProbes: () => {}
}))

const chatKeys: string[] = []

afterEach(async () => {
  installProviderRelayRunGate(null)
  installProviderRelayRoute(null)
  await Promise.all(endedSettlementHosts.splice(0).map((host) => host.dispose()))
  for (const key of chatKeys.splice(0)) {
    forgetListedProviderRelayChat(key)
    forgetProviderRelayRunVerdict(key)
  }
  await Promise.all(
    endedSettlementTempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))
  )
})

describe('kept-relay settlement when the daemon instance dies', () => {
  it('settles a kept relay whose daemon instance is dead as gone, not unverifiable', async () => {
    registerReattachableProviderRelayAgent('claude-code', { provider: 'claude' })
    const chatKey = `chat-dead-daemon-${Date.now()}`
    chatKeys.push(chatKey)
    const { dir, host, client, setInstance } = await createTestHost({
      prefix: 'orca-relay-dead-daemon-',
      closeResults: [{ root: 'exited', tree: 'live' }],
      keepStdoutOpenOnExit: true,
      onCreated: (stdout) => {
        stdout.write('{"type":"unread-tail"}\n')
      }
    })
    const relayId = await spawnTestRelay(host, dir, chatKey)
    const record = relayedRecord(chatKey, relayId, 'claude', 'tok-dead-daemon')
    installProviderRelayRunGate((key) =>
      key === chatKey ? providerRelayRunLiveness(record, { fresh: true }) : Promise.resolve('gone')
    )

    const initial = await launchRelayedProviderProcess(
      { command: '/usr/bin/claude', args: [], cwd: dir },
      { chatKey, markers: { agent: 'claude-code', markers: [] }, only: 'reattach' }
    )
    expect(initial).not.toBeNull()
    await initial!.managed.close()
    await turns()

    // The start is still live: its own word records the relay (ended, close unproven) into the
    // app's kept row. That row is the app's last word from a live start.
    await expect(providerRelayRunLiveness(record, { fresh: true })).resolves.toBe('kept')
    expect(keptProviderRelay(chatKey)).toBeDefined()

    // The daemon start dies: the channel's identity no longer names it, and the probes on this
    // host can never prove the processes gone.
    setInstance('daemon-start-new')
    const channel = providerRelayChannel(client)
    const relay = {
      channel,
      info: host.list([relayId]).relays[0],
      daemonInstance: INSTANCE
    }
    expect(relay.info?.exit).not.toBeNull()
    expect(relay.info?.treeCloseUnproven).toBe(true)

    // Settlement converges from the recorded exit, not from a probe that will not arrive.
    await expect(
      settleEndedKeptProviderRelay(chatKey, relay, { connected: false })
    ).resolves.toBeNull()
    expect(keptProviderRelay(chatKey)).toBeUndefined()
  })

  // Full send path: the next send after the start died must settle the kept relay and launch
  // fresh instead of throwing 'unreachable' and wedging the chat.
  it('settles a kept relay with unproven close when its daemon instance is dead', async () => {
    registerReattachableProviderRelayAgent('claude-code', { provider: 'claude' })
    const chatKey = `chat-dead-daemon-unproven-${Date.now()}`
    chatKeys.push(chatKey)
    const { dir, host, setInstance } = await createTestHost({
      prefix: 'orca-relay-dead-daemon-unproven-',
      closeResults: [{ root: 'exited', tree: 'live' }],
      keepStdoutOpenOnExit: true,
      onCreated: (stdout) => {
        stdout.write('{"type":"unread-tail"}\n')
      }
    })
    const relayId = await spawnTestRelay(host, dir, chatKey)
    const record = relayedRecord(chatKey, relayId, 'claude', 'tok-dead-unproven')
    installProviderRelayRunGate((key) =>
      key === chatKey ? providerRelayRunLiveness(record, { fresh: true }) : Promise.resolve('gone')
    )

    const initial = await launchRelayedProviderProcess(
      { command: '/usr/bin/claude', args: [], cwd: dir },
      { chatKey, markers: { agent: 'claude-code', markers: [] }, only: 'reattach' }
    )
    expect(initial).not.toBeNull()
    await initial!.managed.close()
    await turns()

    // The live start's own word records the relay into the kept row (ended, close unproven).
    await expect(providerRelayRunLiveness(record, { fresh: true })).resolves.toBe('kept')

    // The start dies. The next send is spawn-only: the run gate now converges from the
    // recorded exit, settles the stale relay, and a fresh agent launches in its place.
    setInstance('daemon-start-new')
    const spawned = await launchRelayedProviderProcess(
      { command: '/usr/bin/claude', args: [], cwd: dir },
      { chatKey, markers: { agent: 'claude-code', markers: [] }, only: 'spawn' }
    )
    expect(spawned).not.toBeNull()
    expect(spawned!.reattached).toBe(false)
    expect(keptProviderRelay(chatKey)).toBeUndefined()

    // The settled relay is gone from the app's row; the host now also holds a fresh, live one
    // for the same chat (the old one is still listed on this host object: simulating a new start
    // swaps the channel's nonce, not the host).
    const listed = host.list(undefined, [chatKey]).relays
    expect(listed).toHaveLength(2)
    const fresh = listed.find((info) => info.exit === null)
    expect(fresh?.relayId).not.toBe(relayId)

    await spawned!.managed.close()
    await turns()
  })

  // Honest boundary: when the kept row's snapshot still records the root as running (the app
  // never saw an exit) and the start is dead, no recorded evidence exists and the probes on
  // this host can't complete theirs — the verdict stays 'unknown' and the refusal stands. An
  // orphaned agent may genuinely still be running, and this host can't tell.
  it('keeps a kept relay unverifiable when its recorded snapshot still runs and the start is dead', async () => {
    registerReattachableProviderRelayAgent('claude-code', { provider: 'claude' })
    const chatKey = `chat-dead-daemon-bounded-${Date.now()}`
    chatKeys.push(chatKey)
    const { dir, host, client, setInstance } = await createTestHost({
      prefix: 'orca-relay-dead-daemon-bounded-',
      closeResults: [{ root: 'exited', tree: 'live' }],
      keepStdoutOpenOnExit: true,
      onCreated: (stdout) => {
        stdout.write('{"type":"unread-tail"}\n')
      }
    })
    const relayId = await spawnTestRelay(host, dir, chatKey)
    const record = relayedRecord(chatKey, relayId, 'claude', 'tok-dead-bounded')
    installProviderRelayRunGate((key) =>
      key === chatKey ? providerRelayRunLiveness(record, { fresh: true }) : Promise.resolve('gone')
    )

    const initial = await launchRelayedProviderProcess(
      { command: '/usr/bin/claude', args: [], cwd: dir },
      { chatKey, markers: { agent: 'claude-code', markers: [] }, only: 'reattach' }
    )
    expect(initial).not.toBeNull()

    // No exit was ever recorded: this app's own row names a still-running root (placed straight
    // here, as the app places it when its relay stays kept). Then the start dies.
    const ask = beginProviderRelayRunAsk(chatKey)
    const liveInfo = host.list([relayId]).relays[0]
    expect(liveInfo.exit).toBeNull()
    await placeKeptProviderRelay(
      chatKey,
      {
        channel: providerRelayChannel(client),
        info: liveInfo,
        daemonInstance: INSTANCE,
        reportsOutputEnded: false
      },
      ask
    )
    setInstance('daemon-start-new')
    const row = keptProviderRelay(chatKey)
    expect(row?.info.exit).toBeNull()

    await expect(
      settleEndedKeptProviderRelay(
        chatKey,
        { channel: providerRelayChannel(client), info: row!.info, daemonInstance: INSTANCE },
        { connected: false }
      )
    ).rejects.toThrow(KeptProviderRelayUnreachableError)
    // Nothing is invented: the row stands, the relay stays retryable.
    expect(keptProviderRelay(chatKey)).toBeDefined()
    expect(host.list([relayId]).relays).toHaveLength(1)
  })
})

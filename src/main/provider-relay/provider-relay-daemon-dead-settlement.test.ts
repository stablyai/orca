// #57697 daemon-instance-dead, kept relay: the daemon start that held the kept relay dies while
// the app still holds its row. A recorded root exit settles the run only where the close proved
// the descendant tree gone (or both processes prove gone independently); an unproven tree is
// not terminal evidence, so the run stays retryable rather than settling beside a possibly-live
// subtree. Fixtures (fake managed process, host factory, record helpers) live in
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

import { processesProvenGone } from './provider-relay-exit-probes'
// #57697: on this host the process probes can never complete their proof (no start-time
// table, a reused pid, or a probe past its deadline), so every probe reports 'unproven'.
vi.mock('./provider-relay-exit-probes', () => ({
  provenGone: vi.fn(async () => false),
  agentProvenGone: vi.fn(async () => false),
  processesProvenGone: vi.fn(async () => 'unproven'),
  cancelProviderRelayExitProbes: vi.fn()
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
  // Fault-A review policy, decided explicitly: a recorded root exit is terminal evidence of the
  // run only where the close proved the descendant tree gone. Where the tree's close is unproven
  // and the start can no longer be asked, the recorded exit does not forget a possibly-live
  // subtree: the run falls back to the process proof and, on a host whose proof can never
  // complete, stays 'unknown' and retryable rather than converging. The closed-tree case still
  // converges — that is #57697's recovery path.
  it('keeps a dead-daemon kept relay retryable when its tree close is unproven', async () => {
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
    installProviderRelayRunGate((key, options) =>
      key === chatKey
        ? providerRelayRunLiveness(record, { fresh: true, ...options })
        : Promise.resolve('gone')
    )

    const initial = await launchRelayedProviderProcess(
      { command: '/usr/bin/claude', args: [], cwd: dir },
      { chatKey, markers: { agent: 'claude-code', markers: [] }, only: 'reattach' }
    )
    expect(initial).not.toBeNull()
    await initial!.managed.close()
    await turns()

    // Under #61309, strict tree-close checks keep the exited unproven relay in the kept row.
    await expect(
      providerRelayRunLiveness(record, { fresh: true, requireTreeCloseProof: true })
    ).resolves.toBe('kept')
    expect(keptProviderRelay(chatKey)).toBeDefined()

    // The daemon start dies: the channel's identity no longer names it, and the probes on this
    // host can never prove the processes gone. The unproven tree is not terminal evidence, so
    // the run stays unknown and its kept row survives for the reconciler's next retry instead of
    // settling beside a possibly-live subtree.
    setInstance('daemon-start-new')
    const channel = providerRelayChannel(client)
    const relay = {
      channel,
      info: host.list([relayId]).relays[0],
      daemonInstance: INSTANCE
    }
    expect(relay.info?.exit).not.toBeNull()
    expect(relay.info?.treeCloseUnproven).toBe(true)

    await expect(providerRelayRunLiveness(record, { fresh: true })).resolves.toBe('unknown')
    await expect(
      settleEndedKeptProviderRelay(chatKey, relay, {
        connected: false,
        requireTreeCloseProof: true
      })
    ).rejects.toBeInstanceOf(KeptProviderRelayUnreachableError)
    expect(keptProviderRelay(chatKey)).toBeDefined()
  })

  // Closed-tree counterpart: where the close proved the tree gone, the start's own word settles
  // the run while it is still alive — there is no kept row left to converge from once it dies.
  it('settles a kept relay by its own word while the tree close is proven', async () => {
    registerReattachableProviderRelayAgent('claude-code', { provider: 'claude' })
    const chatKey = `chat-dead-daemon-closed-tree-${Date.now()}`
    chatKeys.push(chatKey)
    const { dir, host, setInstance } = await createTestHost({
      prefix: 'orca-relay-dead-daemon-closed-',
      closeResults: [{ root: 'exited', tree: 'exited' }],
      keepStdoutOpenOnExit: true,
      onCreated: (stdout) => {
        stdout.write('{"type":"unread-tail"}\n')
      }
    })
    const relayId = await spawnTestRelay(host, dir, chatKey)
    const record = relayedRecord(chatKey, relayId, 'claude', 'tok-dead-closed-tree')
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

    // A proven close lets the start forget the ended relay: the run settles 'gone' from its own
    // word, no kept row survives, and the relay leaves the start's listing with it.
    await expect(providerRelayRunLiveness(record, { fresh: true })).resolves.toBe('gone')
    expect(keptProviderRelay(chatKey)).toBeUndefined()
    expect(host.list([relayId]).relays).toHaveLength(0)

    // The start dies. No kept row is left for the recorded-exit case to converge from, and no
    // proof can complete on this host, so the verdict is retryable 'unknown' — the reconciler
    // keeps asking until a host proves the processes gone or a new start answers.
    setInstance('daemon-start-new')
    await expect(providerRelayRunLiveness(record, { fresh: true })).resolves.toBe('unknown')
  })

  // Full send path, unproven tree: the next send after the start died must not start a fresh
  // writer beside a possibly-live subtree. It refuses and leaves the chat retryable.
  it('refuses the next spawn-only send while a dead-daemon kept relay tree close is unproven', async () => {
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

    // Under #61309, strict tree-close checks record the exited unproven relay into the kept row.
    await expect(
      providerRelayRunLiveness(record, { fresh: true, requireTreeCloseProof: true })
    ).resolves.toBe('kept')

    // The start dies. Its unproven tree is not terminal evidence on this host: the send refuses
    // instead of settling the kept relay and starting a second writer, and the kept row survives
    // for the next retry.
    setInstance('daemon-start-new')
    await expect(
      launchRelayedProviderProcess(
        { command: '/usr/bin/claude', args: [], cwd: dir },
        { chatKey, markers: { agent: 'claude-code', markers: [] }, only: 'spawn' }
      )
    ).rejects.toBeInstanceOf(KeptProviderRelayUnreachableError)
    expect(keptProviderRelay(chatKey)).toBeDefined()
    expect(
      host.list(undefined, [chatKey]).relays.find((info) => info.relayId === relayId)
    ).toBeDefined()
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

  // Full send path, closed tree: #57697's recovery — with the tree close proven and the process
  // proof able to complete, the next send after the start died converges the gate and launches
  // fresh in the stale relay's place. This test runs last: it overrides the file-wide
  // 'proof can never complete' mocks, which the earlier tests' cached daemon proofs depend on.
  it('settles a dead-daemon kept relay with a proven tree close when the next send is spawn-only', async () => {
    registerReattachableProviderRelayAgent('claude-code', { provider: 'claude' })
    const chatKey = `chat-dead-daemon-closed-send-${Date.now()}`
    chatKeys.push(chatKey)
    const { dir, host, setInstance } = await createTestHost({
      prefix: 'orca-relay-dead-daemon-closed-send-',
      closeResults: [{ root: 'exited', tree: 'exited' }],
      keepStdoutOpenOnExit: true,
      onCreated: (stdout) => {
        stdout.write('{"type":"unread-tail"}\n')
      }
    })
    const relayId = await spawnTestRelay(host, dir, chatKey)
    const record = relayedRecord(chatKey, relayId, 'claude', 'tok-dead-closed-send')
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

    // A proven close settles the run from the live start's own word; no kept row survives.
    await expect(providerRelayRunLiveness(record, { fresh: true })).resolves.toBe('gone')

    // The start dies. Earlier tests' daemon-proof answers are cached for 2 s; let them lapse so
    // this send's proof — the one that completes — is what settles the run.
    setInstance('daemon-start-new')
    vi.mocked(processesProvenGone).mockResolvedValueOnce('daemon-and-agent-gone')
    const spawned = await launchRelayedProviderProcess(
      { command: '/usr/bin/claude', args: [], cwd: dir },
      { chatKey, markers: { agent: 'claude-code', markers: [] }, only: 'spawn' }
    )
    expect(spawned).not.toBeNull()
    expect(spawned!.reattached).toBe(false)
    expect(keptProviderRelay(chatKey)).toBeUndefined()

    // The settled relay is gone from the app's row and from the dead start's listing (a proven
    // close forgets it); the host now holds a fresh, live one for the same chat.
    const listed = host.list(undefined, [chatKey]).relays
    expect(listed).toHaveLength(1)
    expect(listed[0].relayId).not.toBe(relayId)
    expect(listed[0].exit).toBeNull()

    await spawned!.managed.close()
    await turns()
  })

  it('keeps a natural root exit without treeCloseProven unknown under an unreachable daemon', async () => {
    registerReattachableProviderRelayAgent('claude-code', { provider: 'claude' })
    const chatKey = `chat-dead-daemon-natural-${Date.now()}`
    chatKeys.push(chatKey)
    const { dir, host, client, setInstance } = await createTestHost({
      prefix: 'orca-relay-dead-daemon-natural-',
      closeResults: [{ root: 'exited', tree: 'exited' }],
      keepStdoutOpenOnExit: true
    })
    const relayId = await spawnTestRelay(host, dir, chatKey)
    const record = relayedRecord(chatKey, relayId, 'claude', 'tok-dead-natural')
    const baseInfo = host.list([relayId]).relays[0]
    const channel = providerRelayChannel(client)
    const ask = beginProviderRelayRunAsk(chatKey)
    await placeKeptProviderRelay(
      chatKey,
      {
        channel,
        info: {
          ...baseInfo,
          exit: { code: 0, signal: null },
          treeCloseUnproven: undefined,
          treeCloseProven: undefined
        },
        daemonInstance: INSTANCE,
        reportsOutputEnded: true
      },
      ask
    )

    setInstance('daemon-start-new')
    await expect(providerRelayRunLiveness(record, { fresh: true })).resolves.toBe('unknown')
    expect(keptProviderRelay(chatKey)).toBeDefined()
  })

  it('converges a kept row with exit and positive treeCloseProven under an unreachable daemon', async () => {
    registerReattachableProviderRelayAgent('claude-code', { provider: 'claude' })
    const chatKey = `chat-dead-daemon-pos-proven-${Date.now()}`
    chatKeys.push(chatKey)
    const { dir, host, client, setInstance } = await createTestHost({
      prefix: 'orca-relay-dead-daemon-pos-proven-',
      closeResults: [{ root: 'exited', tree: 'exited' }],
      keepStdoutOpenOnExit: true
    })
    const relayId = await spawnTestRelay(host, dir, chatKey)
    const record = relayedRecord(chatKey, relayId, 'claude', 'tok-dead-pos-proven')
    const baseInfo = host.list([relayId]).relays[0]
    const channel = providerRelayChannel(client)
    const ask = beginProviderRelayRunAsk(chatKey)
    await placeKeptProviderRelay(
      chatKey,
      {
        channel,
        info: {
          ...baseInfo,
          exit: { code: 0, signal: null },
          treeCloseUnproven: undefined,
          treeCloseProven: true
        },
        daemonInstance: INSTANCE,
        reportsOutputEnded: true
      },
      ask
    )

    setInstance('daemon-start-new')
    await expect(providerRelayRunLiveness(record, { fresh: true })).resolves.toBe('gone')
    expect(keptProviderRelay(chatKey)).toBeUndefined()
  })
})

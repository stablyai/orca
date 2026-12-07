import { rm } from 'node:fs/promises'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  KeptProviderRelayEndedError,
  KeptProviderRelayUnreachableError,
  forgetProviderRelayRunVerdict,
  installProviderRelayRoute,
  installProviderRelayRunGate,
  launchRelayedProviderProcess,
  providerRelayRunLiveness,
  registerReattachableProviderRelayAgent,
  withProviderRelayRebind
} from './app-provider-relays'
import {
  beginProviderRelayRunAsk,
  forgetKeptProviderRelay,
  forgetListedProviderRelayChat,
  keptProviderRelay,
  keptProviderRelaySpawnToken,
  keptRunningProviderRelayPid,
  noteProviderRelayRunVerdict,
  placeKeptProviderRelay,
  providerRelayKeptFromLastRun
} from './provider-relay-launch-inventory'
import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import { checkAcpLaunchVersion, takeAcpKeptVersionSkip } from '../acp/launch/acp-launch-version'
import { providerRelayChannel } from './provider-relay-channel'
import { settleEndedKeptProviderRelay } from './provider-relay-ended-settlement'
import { RelayedProviderExitCleanup } from './relayed-provider-exit'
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

describe('ended kept-relay settlement across unproven close and recovery', () => {
  it('treats an exited relay with unproven tree close as gone, never attaches to it, and retries close in the background', async () => {
    registerReattachableProviderRelayAgent('claude-code', { provider: 'claude' })
    const chatKey = `chat-56535-${Date.now()}`
    chatKeys.push(chatKey)
    const { dir, host, calls } = await createTestHost({
      prefix: 'orca-relay-56535-',
      closeResults: [
        { root: 'exited', tree: 'live' },
        { root: 'exited', tree: 'live' },
        { root: 'exited', tree: 'live' },
        { root: 'exited', tree: 'exited' }
      ]
    })
    const relayId = await spawnTestRelay(host, dir, chatKey)
    const record = relayedRecord(chatKey, relayId)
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

    // Exit must detach the retained relay so our own dead attachment does not look like another app.
    const afterStop = host.list([relayId]).relays
    expect(afterStop).toHaveLength(1)
    expect(afterStop[0].exit).not.toBeNull()
    expect(afterStop[0].treeCloseUnproven).toBe(true)
    expect(afterStop[0].attached).toBe(false)

    const tryReattach = () =>
      launchRelayedProviderProcess(
        { command: '/usr/bin/claude', args: [], cwd: dir },
        { chatKey, markers: { agent: 'claude-code', markers: [] }, only: 'reattach' }
      )

    // Exited relay with unproven tree close settles as gone without attaching and retries close in the background.
    calls.length = 0
    await expect(tryReattach()).resolves.toBeNull()
    await turns()
    expect(calls).not.toContain('relayAttach')
    expect(calls).toContain('relayClose')
    expect(calls.filter((call) => call === 'relayList')).toHaveLength(1)
    expect(keptRunningProviderRelayPid(chatKey)).toBeNull()
    expect(keptProviderRelaySpawnToken(chatKey)).toBeNull()

    // Launch rebind sees the exited relay as ended rather than unreachable.
    calls.length = 0
    await expect(withProviderRelayRebind(chatKey, tryReattach)).rejects.toBeInstanceOf(
      KeptProviderRelayEndedError
    )
    await turns()
    expect(calls).not.toContain('relayAttach')
    expect(calls).toContain('relayClose')
    expect(calls.filter((call) => call === 'relayList')).toHaveLength(1)
    expect(host.list([relayId]).relays[0]?.attached).toBe(false)

    // A later retried close that proves tree exit removes the relay from the daemon.
    calls.length = 0
    await expect(tryReattach()).resolves.toBeNull()
    await vi.waitFor(() => expect(host.list([relayId]).relays).toHaveLength(0))
    expect(calls).not.toContain('relayAttach')
    expect(calls).toContain('relayClose')
    expect(calls.filter((call) => call === 'relayList')).toHaveLength(1)
    expect(keptRunningProviderRelayPid(chatKey)).toBeNull()
  })

  it('still refuses a live relay held by another client without closing or attaching', async () => {
    registerReattachableProviderRelayAgent('claude-code', { provider: 'claude' })
    const chatKey = `chat-live-other-${Date.now()}`
    chatKeys.push(chatKey)
    const { dir, host, calls } = await createTestHost({
      prefix: 'orca-relay-live-other-',
      clientId: 'this-app'
    })
    const relayId = await spawnTestRelay(host, dir, chatKey)
    await host.attach('other-app', { socket: new PassThrough() }, relayId, 0)

    const record = relayedRecord(chatKey, relayId, 'claude', 'tok-live')
    installProviderRelayRunGate((key) =>
      key === chatKey ? providerRelayRunLiveness(record, { fresh: true }) : Promise.resolve('gone')
    )

    await expect(
      launchRelayedProviderProcess(
        { command: '/usr/bin/claude', args: [], cwd: dir },
        { chatKey, markers: { agent: 'claude-code', markers: [] }, only: 'reattach' }
      )
    ).rejects.toBeInstanceOf(KeptProviderRelayUnreachableError)
    expect(calls).not.toContain('relayClose')
    expect(calls).not.toContain('relayAttach')
  })

  it('settles an exited unproven relay left attached by an older client during launch rebind once close succeeds', async () => {
    registerReattachableProviderRelayAgent('claude-code', { provider: 'claude' })
    const chatKey = `chat-stale-attached-${Date.now()}`
    chatKeys.push(chatKey)
    const { dir, host, calls } = await createTestHost({
      prefix: 'orca-relay-stale-attached-',
      clientId: 'new-app',
      closeResults: [
        { root: 'exited', tree: 'live' },
        { root: 'exited', tree: 'exited' }
      ]
    })
    const relayId = await spawnTestRelay(host, dir, chatKey)
    await host.attach('older-client', { socket: new PassThrough() }, relayId, 0)
    await expect(host.close(relayId, undefined)).resolves.toBe(false)
    expect(host.list([relayId]).relays[0]).toMatchObject({
      attached: true,
      treeCloseUnproven: true
    })

    const record = relayedRecord(chatKey, relayId, 'claude', 'tok-stale')
    installProviderRelayRunGate((key) =>
      key === chatKey ? providerRelayRunLiveness(record, { fresh: true }) : Promise.resolve('gone')
    )

    await expect(
      withProviderRelayRebind(chatKey, () =>
        launchRelayedProviderProcess(
          { command: '/usr/bin/claude', args: [], cwd: dir },
          { chatKey, markers: { agent: 'claude-code', markers: [] }, only: 'reattach' }
        )
      )
    ).rejects.toBeInstanceOf(KeptProviderRelayEndedError)
    expect(calls).not.toContain('relayAttach')
    expect(calls).toContain('relayClose')
    expect(await providerRelayRunLiveness(record, { fresh: true })).toBe('gone')
    await vi.waitFor(() => expect(host.list([relayId]).relays).toHaveLength(0))
  })

  it('settles in O(1) without full relayList across 100 relays and rejects a switched daemon start', async () => {
    registerReattachableProviderRelayAgent('claude-code', { provider: 'claude' })
    const chatKey = `chat-o1-settle-${Date.now()}`
    chatKeys.push(chatKey)
    const { dir, host, client, calls, listPayloads, setInstance, setOmitCloseFlag } =
      await createTestHost({
        prefix: 'orca-relay-o1-settle-',
        closeResults: [
          { root: 'exited', tree: 'live' },
          { root: 'exited', tree: 'live' },
          { root: 'exited', tree: 'live' },
          { root: 'exited', tree: 'exited' }
        ]
      })
    const channel = providerRelayChannel(client)
    const targetId = await spawnTestRelay(host, dir, chatKey)
    for (let i = 0; i < 100; i++) {
      await spawnTestRelay(host, dir, `${chatKey}-other-${i}`)
    }
    await expect(host.close(targetId, undefined)).resolves.toBe(false)
    const info = host.list([targetId]).relays[0]
    expect(info.treeCloseUnproven).toBe(true)
    const relay = { channel, info, daemonInstance: INSTANCE }

    // Same daemon returning { closed: false } on an exited relay settles as gone in O(1) with 0 relayList calls.
    calls.length = 0
    listPayloads.length = 0
    await expect(
      settleEndedKeptProviderRelay(chatKey, relay, { connected: true })
    ).resolves.toBeNull()
    expect(calls).toEqual(['relayClose'])
    expect(listPayloads).toHaveLength(0)

    // Older daemon returning {} with endedSince falls back to single-relay filtered list, never listing the 100 others.
    setOmitCloseFlag(true)
    calls.length = 0
    listPayloads.length = 0
    await expect(
      settleEndedKeptProviderRelay(chatKey, relay, { connected: true, endedSince: true })
    ).resolves.toBeNull()
    expect(calls).toEqual(['relayClose', 'relayList'])
    expect(listPayloads).toEqual([{ relayIds: [targetId] }])
    setOmitCloseFlag(false)

    // A channel reconnected to another daemon start must NOT trust it when verification is needed, and falls back to the run gate.
    setInstance('daemon-start-different')
    let gateCalls = 0
    installProviderRelayRunGate(async () => {
      gateCalls += 1
      return 'unknown'
    })
    calls.length = 0
    await expect(
      settleEndedKeptProviderRelay(chatKey, relay, { connected: true, endedSince: true })
    ).rejects.toBeInstanceOf(KeptProviderRelayUnreachableError)
    expect(calls).toEqual([])
    expect(gateCalls).toBe(1)

    // Back on the original daemon start, { closed: true } settles in O(1) with 0 relayList calls.
    setInstance(INSTANCE)
    calls.length = 0
    listPayloads.length = 0
    await expect(
      settleEndedKeptProviderRelay(chatKey, relay, { connected: true })
    ).resolves.toBeNull()
    expect(calls).toEqual(['relayClose'])
    expect(listPayloads).toHaveLength(0)
  })

  it('matches forgetKeptProviderRelay by relayId across refreshes and chains overlapping exit closes', async () => {
    const chatKey = `chat-refresh-race-${Date.now()}`
    chatKeys.push(chatKey)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only identity is read by inventory map.
    const channel = providerRelayChannel({} as DaemonClient)
    const baseInfo = {
      relayId: 'relay-race-1',
      chatKey,
      agent: 'claude-code',
      pid: 1234,
      spawnedAtMs: 1,
      cwd: '/tmp',
      attached: false,
      nextSeq: 1,
      ackedSeq: 0,
      pendingCount: 0,
      exit: null
    }
    const relayV1 = { channel, info: { ...baseInfo, nextSeq: 1 }, daemonInstance: INSTANCE }
    const relayV2 = { channel, info: { ...baseInfo, nextSeq: 5 }, daemonInstance: INSTANCE }

    const ask1 = beginProviderRelayRunAsk(chatKey)
    const ask2 = beginProviderRelayRunAsk(chatKey)
    await placeKeptProviderRelay(chatKey, relayV2, ask2)
    await placeKeptProviderRelay(chatKey, relayV1, ask1)
    noteProviderRelayRunVerdict(chatKey, ask2, 'kept')
    noteProviderRelayRunVerdict(chatKey, ask1, 'kept')
    expect(keptProviderRelay(chatKey)?.info.nextSeq).toBe(5)

    forgetKeptProviderRelay(chatKey, relayV1)
    expect(keptProviderRelay(chatKey)).toBeUndefined()

    const firstClose = Promise.withResolvers<{ closed: boolean }>()
    const secondClose = Promise.withResolvers<{ closed: boolean }>()
    let closeCount = 0
    let detachCount = 0
    let rebound = false
    const mockChannel = {
      isBound: () => rebound,
      close: () => (++closeCount === 1 ? firstClose.promise : secondClose.promise),
      detach: async () => {
        detachCount += 1
      }
    }
    const cleanup = new RelayedProviderExitCleanup(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RelayedProviderExitCleanup uses only close, detach, and isBound.
      mockChannel as unknown as typeof channel,
      'relay-overlap'
    )
    void cleanup.close()
    void cleanup.close('brief')
    const detachPromise = cleanup.detachIfRetained()
    secondClose.resolve({ closed: false })
    await turns()
    expect(detachCount).toBe(0)
    firstClose.resolve({ closed: true })
    await detachPromise
    expect(detachCount).toBe(0)

    // If a newer attachment binds the relay while close is pending, stale exit cleanup must not detach it.
    const thirdClose = Promise.withResolvers<{ closed: boolean }>()
    const staleChannel = {
      isBound: () => rebound,
      close: () => thirdClose.promise,
      detach: async () => {
        detachCount += 1
      }
    }
    const staleCleanup = new RelayedProviderExitCleanup(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RelayedProviderExitCleanup uses only close, detach, and isBound.
      staleChannel as unknown as typeof channel,
      'relay-rebound'
    )
    void staleCleanup.close()
    const staleDetach = staleCleanup.detachIfRetained()
    rebound = true
    thirdClose.resolve({ closed: false })
    await staleDetach
    expect(detachCount).toBe(0)
  })

  it('keeps an opensEnded relay attachable while stdout is still draining so late tail lines are not deleted', async () => {
    registerReattachableProviderRelayAgent('acp-opens-ended', {
      provider: 'acp',
      opensEnded: true
    })
    const chatKey = `chat-opens-ended-${Date.now()}`
    chatKeys.push(chatKey)
    let childStdout: PassThrough | null = null
    const { dir, host, calls } = await createTestHost({
      prefix: 'orca-relay-opens-ended-tail-',
      closeResults: [
        { root: 'exited', tree: 'live' },
        { root: 'exited', tree: 'exited' }
      ],
      keepStdoutOpenOnExit: true,
      onCreated: (stdout) => {
        childStdout = stdout
      }
    })
    const relayId = await spawnTestRelay(host, dir, chatKey, 'acp-opens-ended')
    await expect(host.close(relayId, undefined)).resolves.toBe(false)
    expect(host.list([relayId]).relays[0].outputEnded).toBeUndefined()

    const record = relayedRecord(chatKey, relayId, 'acp', 'tok-acp')
    installProviderRelayRunGate((key) =>
      key === chatKey ? providerRelayRunLiveness(record, { fresh: true }) : Promise.resolve('gone')
    )

    // Snapshot while 0 unread lines exist; then a final line arrives before reattach runs.
    expect(await providerRelayRunLiveness(record, { fresh: true })).toBe('kept')
    childStdout!.write('{"type":"final-tail"}\n')
    await turns()

    calls.length = 0
    const reattached = await launchRelayedProviderProcess(
      { command: '/usr/bin/acp', args: [], cwd: dir },
      { chatKey, markers: { agent: 'acp-opens-ended', markers: [] }, only: 'reattach' }
    )
    expect(reattached).not.toBeNull()
    expect(calls).toContain('relayAttach')
    expect(calls).not.toContain('relayClose')

    const received: string[] = []
    reattached!.child.stdout.on('data', (chunk: Buffer) => received.push(chunk.toString('utf8')))
    reattached!.child.releaseOutput()
    childStdout!.end()
    await vi.waitFor(() => {
      expect(received.join('')).toContain('{"type":"final-tail"}')
      expect(host.list([relayId]).relays[0]).toMatchObject({
        outputEnded: true,
        ackedSeq: 1,
        attached: false
      })
    })

    // Once stdout ended and unread output is acked, settlement retries close and proves tree exit.
    await expect(
      launchRelayedProviderProcess(
        { command: '/usr/bin/acp', args: [], cwd: dir },
        { chatKey, markers: { agent: 'acp-opens-ended', markers: [] }, only: 'reattach' }
      )
    ).resolves.toBeNull()
    expect(host.list([relayId]).relays).toHaveLength(0)
  })

  it('preserves draining ACP tail on pre-outputEnded daemons, skips version probes until drained and proven closed, then settles and probes once', async () => {
    registerReattachableProviderRelayAgent('acp-opens-ended', {
      provider: 'acp',
      opensEnded: true
    })
    const chatKey = `chat-acp-version-${Date.now()}`
    chatKeys.push(chatKey)
    let childStdout: PassThrough | null = null
    const { dir, host, client, calls, setOmitCloseFlag, setAdvertiseClosesFinished } =
      await createTestHost({
        prefix: 'orca-relay-acp-version-',
        closeResults: [
          { root: 'exited', tree: 'live' },
          { root: 'exited', tree: 'live' },
          { root: 'exited', tree: 'live' },
          { root: 'exited', tree: 'exited' }
        ],
        keepStdoutOpenOnExit: true,
        onCreated: (stdout) => {
          childStdout = stdout
        }
      })
    // Simulate a surviving v67 (pre-#56229) daemon that omits closesFinishedRelays and outputEnded.
    setAdvertiseClosesFinished(false)
    const relayId = await spawnTestRelay(host, dir, chatKey, 'acp-opens-ended')
    await expect(host.close(relayId, undefined)).resolves.toBe(false)

    const record = relayedRecord(chatKey, relayId, 'acp', 'tok-acp-old')
    installProviderRelayRunGate((key) =>
      key === chatKey ? providerRelayRunLiveness(record, { fresh: true }) : Promise.resolve('gone')
    )
    expect(await providerRelayRunLiveness(record, { fresh: true })).toBe('kept')
    expect(keptRunningProviderRelayPid(chatKey)).toBe(42_535)
    expect(providerRelayKeptFromLastRun(chatKey)).toBe(true)

    let versionReads = 0
    const probe = async () => {
      versionReads += 1
      return { version: '1.2.3' }
    }
    const spec = { agent: 'opencode', minimumVersions: [] }

    // Before relayExit proves stdout ended on the v67 daemon: preflight must skip probing and MUST NOT close/delete the relay.
    calls.length = 0
    const skipped = await checkAcpLaunchVersion(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test checks version probe gating with minimal AcpLaunchSpec fields.
      spec as never,
      { command: '/usr/bin/acp', prefixArgs: [], cwd: dir, env: {}, chat: chatKey },
      true,
      probe
    )
    expect(skipped).toEqual({ status: 'unknown', version: null })
    expect(versionReads).toBe(0)
    expect(takeAcpKeptVersionSkip(chatKey)).toBe(true)
    expect(calls).not.toContain('relayClose')
    expect(host.list([relayId]).relays).toHaveLength(1)

    // A final ACP line arrives while stdout is still draining; reattach replays it and observes relayExit once stdout ends.
    childStdout!.write('{"type":"legacy-final-tail"}\n')
    await turns()

    calls.length = 0
    const reattached = await launchRelayedProviderProcess(
      { command: '/usr/bin/acp', args: [], cwd: dir },
      { chatKey, markers: { agent: 'acp-opens-ended', markers: [] }, only: 'reattach' }
    )
    expect(reattached).not.toBeNull()
    expect(calls).toContain('relayAttach')
    expect(calls).not.toContain('relayClose')

    const received: string[] = []
    reattached!.child.stdout.on('data', (chunk: Buffer) => received.push(chunk.toString('utf8')))
    reattached!.child.releaseOutput()
    childStdout!.end()
    await vi.waitFor(() => {
      expect(received.join('')).toContain('{"type":"legacy-final-tail"}')
      expect(host.list([relayId]).relays[0]).toMatchObject({
        ackedSeq: 1,
        attached: false
      })
    })

    // Settling via verifySingleRelay on a pre-outputEnded daemon returning {} must keep relayExit evidence while still listed.
    setOmitCloseFlag(true)
    await expect(
      settleEndedKeptProviderRelay(
        chatKey,
        {
          channel: providerRelayChannel(client),
          info: host.list([relayId]).relays[0],
          daemonInstance: INSTANCE,
          reportsOutputEnded: false
        },
        { connected: true, endedSince: true }
      )
    ).resolves.toBeNull()
    setOmitCloseFlag(false)
    expect(host.list([relayId]).relays).toHaveLength(1)

    // After relayExit proved stdout ended and unread output is acked, the v67 relay is gone even if treeCloseUnproven is set.
    expect(await providerRelayRunLiveness(record, { fresh: true })).toBe('gone')
    expect(keptRunningProviderRelayPid(chatKey)).toBeNull()

    // Version probe runs once and skippedForKept stays false without waiting on tree proof.
    const checked = await checkAcpLaunchVersion(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test checks version probe gating with minimal AcpLaunchSpec fields.
      spec as never,
      { command: '/usr/bin/acp', prefixArgs: [], cwd: dir, env: {}, chat: chatKey },
      true,
      probe
    )
    expect(checked.version).toBe('1.2.3')
    expect(versionReads).toBe(1)
    expect(takeAcpKeptVersionSkip(chatKey)).toBe(false)
    expect(keptProviderRelay(chatKey)).toBeUndefined()
    expect(await providerRelayRunLiveness(record, { fresh: true })).toBe('gone')
    await vi.waitFor(() => expect(host.list([relayId]).relays).toHaveLength(0))
  })

  it('selects refusal reason from the single verification snapshot when saved info.exit was null', async () => {
    registerReattachableProviderRelayAgent('claude-code', { provider: 'claude' })
    const chatKey = `chat-verify-reason-${Date.now()}`
    chatKeys.push(chatKey)
    const { dir, host, client } = await createTestHost({
      prefix: 'orca-relay-verify-reason-',
      closeResults: [{ root: 'exited', tree: 'live' }]
    })
    const channel = providerRelayChannel(client)
    const relayId = await spawnTestRelay(host, dir, chatKey)
    const staleLiveInfo = host.list([relayId]).relays[0]
    expect(staleLiveInfo.exit).toBeNull()
    const staleRelay = { channel, info: staleLiveInfo, daemonInstance: INSTANCE }

    // While verified live, attach failure reports attach-failed.
    await expect(
      settleEndedKeptProviderRelay(chatKey, staleRelay, { connected: true })
    ).rejects.toMatchObject({ code: 'attach-failed' })

    // Once the relay exits with unproven tree close, the same stale info settles as gone.
    await expect(host.close(relayId, undefined)).resolves.toBe(false)
    expect(host.list([relayId]).relays[0]).toMatchObject({ treeCloseUnproven: true })
    await expect(
      settleEndedKeptProviderRelay(chatKey, staleRelay, { connected: true })
    ).resolves.toBeNull()
  })

  // xiha 事项49 fault A3/A5: unread output must never wedge a chat permanently. A Claude relay
  // (not an opensEnded integration) whose agent exited with lines no app took refuses the next
  // spawn fail-closed while its close is unproven, then the settlement's close retry proves the
  // tree exited and the same send recovers — unread history blocks nothing permanently.
  it('recovers a send when an exited Claude relay keeps unread output, without a second writer beside it', async () => {
    registerReattachableProviderRelayAgent('claude-code', { provider: 'claude' })
    const chatKey = `chat-unread-claude-${Date.now()}`
    chatKeys.push(chatKey)
    let childStdout: PassThrough | null = null
    const { dir, host, calls } = await createTestHost({
      prefix: 'orca-relay-unread-claude-',
      // One extra unproven close: with the A1 in-send settle (事项49), a first spawn-only send
      // consumes a close and may settle; this arc checks the fail-closed refusal BEFORE any close
      // proves the tree, then recovery via the reattach-style send.
      closeResults: [
        { root: 'exited', tree: 'live' },
        { root: 'exited', tree: 'live' },
        { root: 'exited', tree: 'exited' }
      ],
      keepStdoutOpenOnExit: true,
      onCreated: (stdout) => {
        childStdout = stdout
      }
    })
    const relayId = await spawnTestRelay(host, dir, chatKey)
    childStdout!.write('{"type":"unread-tail"}\n')
    const record = relayedRecord(chatKey, relayId, 'claude', 'tok-unread')
    installProviderRelayRunGate((key) =>
      key === chatKey ? providerRelayRunLiveness(record, { fresh: true }) : Promise.resolve('gone')
    )

    // Attach the kept relay once so the app's inventory holds it; its unread tail stays unacked.
    const initial = await launchRelayedProviderProcess(
      { command: '/usr/bin/claude', args: [], cwd: dir },
      { chatKey, markers: { agent: 'claude-code', markers: [] }, only: 'reattach' }
    )
    expect(initial).not.toBeNull()
    await initial!.managed.close()
    await turns()
    const listed = host.list([relayId]).relays[0]
    expect(listed.exit).not.toBeNull()
    expect(listed.treeCloseUnproven).toBe(true)
    expect(listed.ackedSeq).toBeLessThan(listed.nextSeq - 1)

    // Fail-closed while the close is unproven: a spawn refuses, no second writer starts.
    const trySend = () =>
      launchRelayedProviderProcess(
        { command: '/usr/bin/claude', args: [], cwd: dir },
        { chatKey, markers: { agent: 'claude-code', markers: [] }, only: 'reattach' }
      )
    calls.length = 0
    await expect(
      launchRelayedProviderProcess(
        { command: '/usr/bin/claude', args: [], cwd: dir },
        { chatKey, markers: { agent: 'claude-code', markers: [] }, only: 'spawn' }
      )
    ).rejects.toBeInstanceOf(KeptProviderRelayUnreachableError)
    expect(calls).not.toContain('relayAttach')

    // The recovery send (reattach-like, as the app's rebind path runs) retries the close,
    // proves the tree exited, settles the run gone, and clears the kept relay.
    await expect(trySend()).resolves.toBeNull()
    expect(calls).not.toContain('relayAttach')
    expect(host.list([relayId]).relays).toHaveLength(0)

    // The same send as a fresh spawn now starts: the unread tail wedged nothing permanently, and
    // the fresh writer binds only the new relay it spawned (the old relay is already gone above).
    calls.length = 0
    await expect(
      launchRelayedProviderProcess(
        { command: '/usr/bin/claude', args: [], cwd: dir },
        { chatKey, markers: { agent: 'claude-code', markers: [] }, only: 'spawn' }
      )
    ).resolves.not.toBeNull()
    expect(calls).toContain('relaySpawn')
    expect(calls).toContain('relayAttach')
  })

  // xiha 事项49 fault A5 (the incident's exact shape): a kept relay whose agent is dead but whose
  // close is unproven (unread tail, tree unproven) settles once a close proves the tree exited —
  // a send during the kept window refuses fail-closed, and the same send afterwards recovers.
  it('settles a kept relay with unread output once its close proves the tree exited', async () => {
    registerReattachableProviderRelayAgent('claude-code', { provider: 'claude' })
    const chatKey = `chat-dead-pid-unread-${Date.now()}`
    chatKeys.push(chatKey)
    let childStdout: PassThrough | null = null
    const { dir, host } = await createTestHost({
      prefix: 'orca-relay-dead-pid-unread-',
      closeResults: [
        { root: 'exited', tree: 'live' },
        { root: 'exited', tree: 'exited' }
      ],
      keepStdoutOpenOnExit: true,
      onCreated: (stdout) => {
        childStdout = stdout
      }
    })
    const relayId = await spawnTestRelay(host, dir, chatKey)
    childStdout!.write('{"type":"pending-tail"}\n')
    const record = relayedRecord(chatKey, relayId, 'claude', 'tok-dead-pid')
    installProviderRelayRunGate((key) =>
      key === chatKey ? providerRelayRunLiveness(record, { fresh: true }) : Promise.resolve('gone')
    )
    const initial = await launchRelayedProviderProcess(
      { command: '/usr/bin/claude', args: [], cwd: dir },
      { chatKey, markers: { agent: 'claude-code', markers: [] }, only: 'reattach' }
    )
    expect(initial).not.toBeNull()
    await initial!.managed.close()
    // The close left the run kept (dead agent, unproven tree, unread tail). A next send asks the
    // run gate again, which re-lists the relay into the inventory before refusing; the inventory
    // row (not the raw record) is what settlement consumes.
    await expect(providerRelayRunLiveness(record, { fresh: true })).resolves.toBe('kept')
    const kept = keptProviderRelay(chatKey)!
    // Settlement of an exited, unattachable relay with unread output retries the close; once it
    // proves the tree exited (second close result) the run settles gone and the relay is removed.
    await expect(
      settleEndedKeptProviderRelay(chatKey, kept!, { connected: true })
    ).resolves.toBeNull()
    expect(keptProviderRelay(chatKey)).toBeUndefined()
    expect(host.list([relayId]).relays).toHaveLength(0)
  })

  // xiha 事项49 fault A1: a spawn-only provider (Claude never reattaches) must not refuse a send
  // forever when its kept relay's agent is already exit-proven. The same single send settles the
  // dead relay (close reties prove the tree) and then starts fresh; a relay the close can't prove
  // still refuses fail-closed.
  it('lets a spawn-only send settle an exit-proven kept relay and start fresh in one send', async () => {
    registerReattachableProviderRelayAgent('claude-code', { provider: 'claude' })
    const chatKey = `chat-spawn-settle-${Date.now()}`
    chatKeys.push(chatKey)
    let childStdout: PassThrough | null = null
    const { dir, host, calls } = await createTestHost({
      prefix: 'orca-relay-spawn-settle-',
      closeResults: [
        { root: 'exited', tree: 'live' },
        { root: 'exited', tree: 'exited' }
      ],
      keepStdoutOpenOnExit: true,
      onCreated: (stdout) => {
        childStdout = stdout
      }
    })
    const relayId = await spawnTestRelay(host, dir, chatKey)
    childStdout!.write('{"type":"unread-tail"}\n')
    const record = relayedRecord(chatKey, relayId, 'claude', 'tok-spawn-settle')
    installProviderRelayRunGate((key) =>
      key === chatKey ? providerRelayRunLiveness(record, { fresh: true }) : Promise.resolve('gone')
    )
    const initial = await launchRelayedProviderProcess(
      { command: '/usr/bin/claude', args: [], cwd: dir },
      { chatKey, markers: { agent: 'claude-code', markers: [] }, only: 'reattach' }
    )
    expect(initial).not.toBeNull()
    await initial!.managed.close()
    // The run asks its gate again (as its next send does): kept again, row placed.
    await expect(providerRelayRunLiveness(record, { fresh: true })).resolves.toBe('kept')

    // The send itself (spawn-only, no reattach step anywhere) settles and starts fresh.
    calls.length = 0
    const fresh = await launchRelayedProviderProcess(
      { command: '/usr/bin/claude', args: [], cwd: dir },
      { chatKey, markers: { agent: 'claude-code', markers: [] }, only: 'spawn' }
    )
    expect(fresh).not.toBeNull()
    expect(calls).toContain('relayClose')
    expect(host.list([relayId]).relays).toHaveLength(0)
    // The fresh writer runs beside nothing: the old relay is gone before its spawn admitted.
  })

  it('still refuses a spawn-only send while the close cannot prove the tree exited', async () => {
    registerReattachableProviderRelayAgent('claude-code', { provider: 'claude' })
    const chatKey = `chat-spawn-refuse-${Date.now()}`
    chatKeys.push(chatKey)
    let childStdout: PassThrough | null = null
    const { dir, host } = await createTestHost({
      prefix: 'orca-relay-spawn-refuse-',
      closeResults: [
        { root: 'exited', tree: 'live' },
        { root: 'exited', tree: 'live' }
      ],
      keepStdoutOpenOnExit: true,
      onCreated: (stdout) => {
        childStdout = stdout
      }
    })
    const relayId = await spawnTestRelay(host, dir, chatKey)
    childStdout!.write('{"type":"unread-tail"}\n')
    const record = relayedRecord(chatKey, relayId, 'claude', 'tok-spawn-refuse')
    installProviderRelayRunGate((key) =>
      key === chatKey ? providerRelayRunLiveness(record, { fresh: true }) : Promise.resolve('gone')
    )
    const initial = await launchRelayedProviderProcess(
      { command: '/usr/bin/claude', args: [], cwd: dir },
      { chatKey, markers: { agent: 'claude-code', markers: [] }, only: 'reattach' }
    )
    expect(initial).not.toBeNull()
    await initial!.managed.close()
    await expect(providerRelayRunLiveness(record, { fresh: true })).resolves.toBe('kept')
    // The close's own detach settles asynchronously; the refusal itself must be fail-closed either
    // way, and once it lands the relay stays listed but attached to no one.
    await vi.waitFor(() => {
      const listed = host.list([relayId]).relays[0]
      expect(listed).toBeDefined()
      expect(listed?.attached ?? false).toBe(false)
    })

    // The tree never proves exited: fail-closed, the send refuses and nothing starts beside it.
    await expect(
      launchRelayedProviderProcess(
        { command: '/usr/bin/claude', args: [], cwd: dir },
        { chatKey, markers: { agent: 'claude-code', markers: [] }, only: 'spawn' }
      )
    ).rejects.toBeInstanceOf(KeptProviderRelayUnreachableError)
    expect(host.list([relayId]).relays).toHaveLength(1)
    expect(host.list([relayId]).relays[0].attached).toBe(false)
  })

  // fault-A review: two spawn-only sends of the same chat fired concurrently would each settle
  // the shared kept relay and each start an agent for the chat: two live writers. The chat's
  // spawn-only settle-and-spawn sequences now run one at a time, and the later one rechecks the
  // settled state inside its spawn fence: the earlier send's live agent refuses it.
  it('starts exactly one agent when two spawn-only sends of one chat land concurrently', async () => {
    registerReattachableProviderRelayAgent('claude-code', { provider: 'claude' })
    const chatKey = `chat-spawn-race-${Date.now()}`
    chatKeys.push(chatKey)
    let childStdout: PassThrough | null = null
    const { dir, host, calls } = await createTestHost({
      prefix: 'orca-relay-spawn-race-',
      // One close proves the tree: the kept relay settles on the first spawn-only send's settle,
      // leaving the concurrent second send to find the chat already settled and already spawned.
      closeResults: [{ root: 'exited', tree: 'exited' }],
      keepStdoutOpenOnExit: true,
      onCreated: (stdout) => {
        childStdout = stdout
      }
    })
    const relayId = await spawnTestRelay(host, dir, chatKey)
    childStdout!.write('{"type":"unread-tail"}\n')
    const record = relayedRecord(chatKey, relayId, 'claude', 'tok-spawn-race')
    installProviderRelayRunGate((key) =>
      key === chatKey ? providerRelayRunLiveness(record, { fresh: true }) : Promise.resolve('gone')
    )
    // The chat's agent runs under the app (kept row placed), then ends with its tree proven.
    const initial = await launchRelayedProviderProcess(
      { command: '/usr/bin/claude', args: [], cwd: dir },
      { chatKey, markers: { agent: 'claude-code', markers: [] }, only: 'reattach' }
    )
    expect(initial).not.toBeNull()
    await initial!.managed.close()

    // Both sends go out at once: one settles and spawns; the other must refuse, not start a
    // second writer for the same chat.
    calls.length = 0
    const first = launchRelayedProviderProcess(
      { command: '/usr/bin/claude', args: [], cwd: dir },
      { chatKey, markers: { agent: 'claude-code', markers: [] }, only: 'spawn' }
    )
    let second: unknown
    const secondOutcome = launchRelayedProviderProcess(
      { command: '/usr/bin/claude', args: [], cwd: dir },
      { chatKey, markers: { agent: 'claude-code', markers: [] }, only: 'spawn' }
    ).then(
      (value) => (second = value),
      (error) => (second = error)
    )
    const spawned = await first
    await secondOutcome
    expect(spawned).not.toBeNull()
    expect(second).toBeInstanceOf(KeptProviderRelayUnreachableError)
    // The chat has exactly one live writer: one spawn, the old relay gone.
    expect(calls.filter((call) => call === 'relaySpawn')).toHaveLength(1)
    expect(host.list([relayId]).relays).toHaveLength(0)
    expect(host.sessionCounts().runningRelays).toBe(1)
  })
})

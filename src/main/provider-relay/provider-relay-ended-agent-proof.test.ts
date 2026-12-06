import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { newerDaemonRelayProbes } from '../daemon/providers/routing/daemon-newer-protocol-relay-clients'
import {
  forgetProviderRelayRunVerdict,
  KeptProviderRelayEndedError,
  KeptProviderRelayUnreachableError,
  providerRelayRunLiveness,
  providerRelayRunUnknown,
  registerReattachableProviderRelayAgent,
  settleListedEndedProviderRelay,
  withProviderRelayRebind
} from './app-provider-relays'
import { providerGroupAbsent } from '../provider-process/provider-group-orphan-guard'
import { providerOwnerPidAbsent } from '../provider-process/provider-process-row-read'
import { openTestDaemonOwnershipJournal } from './daemon-ownership-journal.test-fixture'
import { stopListedDedicatedProviderRelay } from './provider-relay-chat-drop'
import {
  agentWithGroupSurvivor,
  cleanupEndedUnprovenRuns,
  endedUnprovenRun,
  goneAgent,
  liveAgent,
  liveAgentWithAnotherToken,
  liveProcessRecorded
} from './provider-relay-ended-unproven-run.test-fixture'
import { spawnTestRelay } from './provider-relay-host.test-fixture'
import { providerRelayKeptFromLastRun } from './provider-relay-launch-inventory'

let journal: Awaited<ReturnType<typeof openTestDaemonOwnershipJournal>>

beforeEach(async () => {
  journal = await openTestDaemonOwnershipJournal()
})

afterEach(async () => {
  await cleanupEndedUnprovenRuns()
  await journal.remove()
})

const describeUnix = process.platform === 'win32' ? describe.skip : describe

describeUnix('a run whose daemon start can never prove its ended agent closed', () => {
  it('starts a new agent that takes the send once the old agent and its group are proven gone', async () => {
    await journal.publish()
    const run = await endedUnprovenRun('owned', goneAgent())

    // App launch reads the run as over, and its reattach ends as gone so the cut turn gets its offer.
    expect(await providerRelayRunLiveness(run.record, { observe: true, restart: true })).toBe(
      'gone'
    )
    expect(await providerRelayRunLiveness(run.record, { restart: true })).toBe('gone')
    await expect(
      withProviderRelayRebind(run.chatKey, () => run.launch('reattach'))
    ).rejects.toBeInstanceOf(KeptProviderRelayEndedError)

    // A send: nothing to reattach, then the daemon starts the chat's new agent.
    run.calls.length = 0
    await expect(run.launch('reattach')).resolves.toBeNull()
    expect(run.calls).not.toContain('relayAttach')
    expect(providerRelayKeptFromLastRun(run.chatKey)).toBe(false)
    const started = await run.launch('spawn')
    expect(started).toMatchObject({ reattached: false })
    expect(run.calls).toContain('relaySpawn')

    // The send's line reaches the new agent and never the ended one.
    const [endedInput, startedInput] = run.inputs
    const taken: string[] = []
    endedInput.on('data', () => taken.push('ended agent'))
    startedInput.on('data', (chunk: Buffer) => taken.push(chunk.toString('utf8')))
    started!.child.stdin.write('{"type":"user"}\n')
    await vi.waitFor(() => expect(taken.join('')).toBe('{"type":"user"}\n'))

    // Its daemon still lists the ended relay, beside the one agent that runs.
    const listed = run.host.list(undefined, [run.chatKey]).relays
    expect(listed.find((info) => info.relayId === run.relayId)?.treeCloseUnproven).toBe(true)
    expect(listed.filter((info) => info.exit === null).map((info) => info.relayId)).toEqual([
      started!.child.relayId
    ])
    await started!.managed.close()
  })

  it('goes ahead whatever its daemon answers a close, on a first ask or a relay already kept', async () => {
    await journal.publish()
    for (const closeAnswers of [true, false]) {
      // `closed: false`, or a reply with no verdict that leaves the relay listed.
      const cold = await endedUnprovenRun(`cold-${closeAnswers}`, goneAgent())
      cold.setOmitCloseFlag(!closeAnswers)
      await expect(cold.launch('reattach')).resolves.toBeNull()
      const started = await cold.launch('spawn')
      expect(started).toMatchObject({ reattached: false })
      await started!.managed.close()

      // Kept by an earlier refused ask while a process stayed in the agent's group.
      const agent = await agentWithGroupSurvivor()
      const warm = await endedUnprovenRun(`warm-${closeAnswers}`, agent)
      warm.setOmitCloseFlag(!closeAnswers)
      await warm.refused()
      expect(providerRelayKeptFromLastRun(warm.chatKey)).toBe(true)
      process.kill(-agent.pid, 'SIGKILL')
      await vi.waitFor(async () => {
        await expect(warm.launch('reattach')).resolves.toBeNull()
      })
    }
  })

  it('still refuses when nothing shows the daemon lists its agents by their own pid', async () => {
    // No record: a daemon on the compatibility path lists a supervisor, whose exit proves nothing.
    // Whatever its close answers, the start is refused the same way.
    for (const closeAnswers of [true, false]) {
      const unowned = await endedUnprovenRun(`unowned-${closeAnswers}`, goneAgent())
      unowned.setOmitCloseFlag(!closeAnswers)
      await unowned.refused()
    }

    // A record another process published says nothing about this daemon either.
    await journal.publish({ ownerPid: process.ppid })
    const other = await endedUnprovenRun('other-owner', goneAgent())
    await other.refused()
  })

  it("still refuses on a record that is not this daemon start's own, from this boot and host", async () => {
    for (const [name, as] of [
      ['boot', { bootId: '00000000-0000-4000-8000-000000000000' }],
      ['host', { hostname: 'another-host.invalid' }],
      ['folder', { statePath: '/another/runtime/chat-relay/provider-processes' }]
    ] as const) {
      await journal.publish(as)
      const run = await endedUnprovenRun(`other-${name}`, goneAgent())
      await run.refused()
    }
    await journal.publish()

    // The client reaches its daemon by another runtime folder's socket, or with another's token.
    const socket = await endedUnprovenRun('socket', goneAgent())
    socket.setDaemonProcess({ ...socket.daemon, socketPath: '/another/runtime/daemon.sock' })
    await socket.refused()
    const token = await endedUnprovenRun('token-path', goneAgent())
    token.setDaemonProcess({ ...token.daemon, tokenPath: '/another/runtime/daemon.token' })
    await token.refused()

    // The process under the daemon's pid was launched under another nonce than the run recorded,
    // or under one that only starts with it.
    for (const launchedAs of [() => 'another-launch', (nonce: string) => `${nonce}0`]) {
      const launcher = await endedUnprovenRun('launcher', goneAgent(), undefined, launchedAs)
      await launcher.refused()
    }
  })

  it('still refuses while its daemon lists another agent for the chat that may run', async () => {
    await journal.publish()
    const run = await endedUnprovenRun('other-writer', goneAgent())
    // An earlier start whose reply was lost: its daemon registered the agent, and no app took it.
    const late = await spawnTestRelay(run.host, run.dir, run.chatKey)
    await run.refused()
    // It ended the same unprovable way, with nothing left under its pid or in its group.
    await expect(run.host.close(late, undefined)).resolves.toBe(false)
    await vi.waitFor(async () => {
      await expect(run.launch('reattach')).resolves.toBeNull()
    })
  })

  it('still refuses beside an ended relay of an agent that may leave a writer outside its group', async () => {
    await journal.publish()
    const run = await endedUnprovenRun('other-agent', goneAgent())
    registerReattachableProviderRelayAgent('detaching-agent', { provider: 'codex' })
    const other = await spawnTestRelay(run.host, run.dir, run.chatKey, 'detaching-agent')
    await expect(run.host.close(other, undefined)).resolves.toBe(false)
    const pid = run.placement.agent.pid
    expect(run.host.list([other]).relays[0]).toMatchObject({ pid, treeCloseUnproven: true })
    expect(providerOwnerPidAbsent(pid)).toBe(true)
    expect(providerGroupAbsent(pid)).toBe(true)
    await run.refused()

    // Only its daemon's word ends that relay: once the tree is proven closed, the chat starts.
    run.proveCloses()
    await expect(run.host.close(other, undefined)).resolves.toBe(true)
    await vi.waitFor(async () => {
      await expect(run.launch('reattach')).resolves.toBeNull()
    })
  })

  it("takes a reused pid for the agent's end only when its process started after the recorded one", async () => {
    await journal.publish()

    // The pid now belongs to a process started a minute after the agent the run recorded.
    const reused = await endedUnprovenRun('reused', await liveProcessRecorded(-60_000))
    await expect(reused.launch('reattach')).resolves.toBeNull()

    // Started before the recorded agent, or with no start recorded: no reuse anyone can prove.
    const earlier = await endedUnprovenRun('earlier', await liveProcessRecorded(60_000))
    await earlier.refused()
    const unrecorded = await endedUnprovenRun('unrecorded', {
      ...(await liveProcessRecorded(0)),
      processStartTimeMs: null
    })
    await unrecorded.refused()
  })

  it('grants nothing and changes nothing once a close, deletion or new run fenced its ask off', async () => {
    await journal.publish()
    // Kept by an earlier refused ask while a process stayed in the agent's group.
    const agent = await agentWithGroupSurvivor()
    const run = await endedUnprovenRun('fenced', agent)
    await run.refused()
    process.kill(-agent.pid, 'SIGKILL')
    // Until its last member is reaped the group still answers, so wait for no process at all.
    await vi.waitFor(() => {
      expect(providerGroupAbsent(agent.pid)).toBe(true)
    })
    run.calls.length = 0

    const asked = providerRelayRunLiveness(run.record, { fresh: true, restart: true })
    // The chat's run was replaced while the ask was still reading the old one.
    forgetProviderRelayRunVerdict(run.chatKey)
    await expect(asked).resolves.toBe('unknown')
    expect(run.calls).not.toContain('relayClose')
    expect(providerRelayKeptFromLastRun(run.chatKey)).toBe(true)
    expect(providerRelayRunUnknown(run.chatKey)).toBe(false)

    // An ask nothing fenced off still ends the run.
    await expect(
      providerRelayRunLiveness(run.record, { fresh: true, restart: true })
    ).resolves.toBe('gone')
    expect(providerRelayKeptFromLastRun(run.chatKey)).toBe(false)
  })

  it('still refuses while the agent or anything in its group may run, or its daemon start cannot say', async () => {
    await journal.publish()

    const live = await endedUnprovenRun('live', await liveAgent())
    await live.refused()

    // Another run's token under the recorded pid and start time proves no exit and no pid reuse.
    const token = await endedUnprovenRun('token', await liveAgentWithAnotherToken())
    await token.refused()

    // The client speaks for another start of the daemon than the run recorded.
    const restarted = await endedUnprovenRun('restarted', goneAgent())
    restarted.setStartedAtMs(1)
    await restarted.refused()

    // The client now speaks for another daemon start: the run's own start cannot be asked.
    const unknown = await endedUnprovenRun('unknown', goneAgent())
    unknown.setInstance('daemon-start-elsewhere')
    await unknown.refused()
  })

  it("still refuses a relay under a newer Orca's daemon", async () => {
    await journal.publish()
    const run = await endedUnprovenRun('newer', goneAgent())
    const [newer] = newerDaemonRelayProbes({
      runtimeDir: run.dir,
      protocols: [9_999],
      instances: new Map()
    })
    // The stub keeps answering; only its class marks it as a newer daemon's relay client.
    Object.setPrototypeOf(run.client, Object.getPrototypeOf(newer))
    await run.refused()
  })

  it("leaves every caller but a restart on its daemon's word", async () => {
    await journal.publish()
    const run = await endedUnprovenRun('strict', goneAgent())

    // A read that is no restart (a rewind, another integration's cleanup) still finds it kept.
    expect(await providerRelayRunLiveness(run.record, { observe: true })).toBe('kept')

    // A deletion asks, then demands the close: cold (nothing listed yet) and warm.
    for (const _ of ['cold', 'warm']) {
      run.calls.length = 0
      expect(await stopListedDedicatedProviderRelay(run.chatKey)).toBe(false)
      expect(run.calls).toContain('relayClose')
      expect(providerRelayKeptFromLastRun(run.chatKey)).toBe(true)
    }

    expect(await providerRelayRunLiveness(run.record, { fresh: true })).toBe('kept')

    // A launch preflight's settlement of the listed relay still refuses on the unproven close.
    await expect(settleListedEndedProviderRelay(run.chatKey)).rejects.toBeInstanceOf(
      KeptProviderRelayUnreachableError
    )

    // The chat's own restart still goes ahead.
    await expect(run.launch('reattach')).resolves.toBeNull()
  })
})

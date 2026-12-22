import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it } from 'vitest'
import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import type { ManagedProviderProcess } from '../provider-process/managed-provider-process'
import type { ProviderProcessCloseResult } from '../provider-process/provider-process-close'
import { ProviderRelayHost } from '../daemon/provider-relay/provider-relay-host'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { CodexKeptServers } from '../codex/app-server/shared-servers/codex-shared-server-kept-servers'
import { codexPooledRunGate } from '../codex/app-server/shared-servers/codex-shared-server-kept-runs'
import { CODEX_SHARED_RELAY_AGENT } from '../codex/app-server/shared-servers/codex-shared-server-relay'
import { CODEX_RELAY_AGENT } from '../codex/app-server/codex-app-server-relay'
import {
  KeptProviderRelayUnreachableError,
  detachProviderRelayToDaemon,
  forgetProviderRelayRunVerdict,
  installProviderRelayRoute,
  installProviderRelayRunGate,
  launchRelayedProviderProcess,
  providerRelayRunLiveness,
  type ProviderRelayRunRecord
} from './app-provider-relays'
import {
  beginProviderRelayRunAsk,
  forgetListedProviderRelayChat,
  invalidateProviderRelayLookup,
  keptProviderRelay,
  listProviderRelayInstance,
  lookupProviderRelayInstance,
  noteProviderRelayRunVerdict,
  placeKeptProviderRelay
} from './provider-relay-launch-inventory'
import { providerRelayChannel } from './provider-relay-channel'
import {
  bumpProviderRelayListingEpoch,
  currentProviderRelayListingEpoch,
  providerRelayListingInvalidatedSince
} from './provider-relay-listing-epochs'

const INSTANCE = 'daemon-start-57371'
const tempDirs: string[] = []
const chatKeys: string[] = []
const hosts: ProviderRelayHost[] = []

function fakeManagedProcess(
  nextCloseResult: () => ProviderProcessCloseResult
): ManagedProviderProcess {
  const child = Object.assign(new EventEmitter(), {
    pid: 42_571,
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    ready: Promise.resolve()
  })
  const exitListeners: ((exit: {
    code: number | null
    signal: NodeJS.Signals | null
    processless: boolean
  }) => void)[] = []
  let exited = false
  let lastCloseResult: ProviderProcessCloseResult | null = null
  let exitStatus: {
    code: number | null
    signal: NodeJS.Signals | null
    processless: boolean
  } | null = null
  const exitDeferred = Promise.withResolvers<void>()
  const managed = {
    child,
    supervised: false,
    processless: false,
    get rootVerdict() {
      return exited ? 'exited' : 'live'
    },
    get rootExitObserved() {
      return exited
    },
    get lastCloseResult() {
      return lastCloseResult
    },
    get exitStatus() {
      return exitStatus
    },
    exitPromise: exitDeferred.promise,
    executableMissing: false,
    spawnAbsence: null,
    stderrTail: () => '',
    onExit: (
      listener: (exit: {
        code: number | null
        signal: NodeJS.Signals | null
        processless: boolean
      }) => void
    ) => {
      if (exitStatus) {
        listener(exitStatus)
      } else {
        exitListeners.push(listener)
      }
    },
    terminateTree: async () => ({ root: 'exited', tree: 'exited' }),
    close: async () => {
      const result = nextCloseResult()
      lastCloseResult = result
      if (result.root === 'exited' && !exited) {
        exited = true
        exitStatus = { code: 0, signal: null, processless: false }
        child.stdout.end()
        child.stderr.end()
        for (const listener of exitListeners) {
          listener(exitStatus)
        }
        exitDeferred.resolve()
      }
      return result
    },
    closeWriter: async () => nextCloseResult()
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ProviderRelay uses only these ManagedProviderProcess members.
  return managed as unknown as ManagedProviderProcess
}

async function createSharedRelayHarness(
  prefix: string,
  closeResults: ProviderProcessCloseResult[] = [{ root: 'exited', tree: 'exited' }],
  options: {
    instance?: string
    legacyUnfilteredList?: boolean
    onRelayList?: (count: number) => void
  } = {}
) {
  const instance = options.instance ?? INSTANCE
  let relayListCalls = 0
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  const queue = [...closeResults]
  const host = new ProviderRelayHost({
    runtimeDir: dir,
    appVersion: '1.4.291',
    entryPath: null,
    daemonInstance: instance,
    platform: 'linux',
    acceptsWork: () => true,
    onLiveCountChanged: () => {},
    log: () => {},
    prepareDirectory: async () => ({
      directory: dir,
      spawn: () => fakeManagedProcess(() => queue.shift() ?? { root: 'exited', tree: 'exited' }),
      reaper: () => ({
        capture: async () => {},
        reap: async () => 'exited',
        treeVerdict: 'exited',
        forcedReapAttempted: false
      })
    })
  })
  hosts.push(host)

  const clientId = 'client-1'
  const eventListeners = new Set<(raw: unknown) => void>()
  const stream = new PassThrough()
  let buffer = ''
  stream.on('data', (chunk: Buffer) => {
    buffer += chunk.toString('utf8')
    const lines = buffer.split('\n')
    buffer = lines.pop() ?? ''
    for (const line of lines) {
      if (!line) {
        continue
      }
      const parsed: unknown = JSON.parse(line)
      for (const listener of eventListeners) {
        listener(parsed)
      }
    }
  })

  let failNextDetach: { mode: 'before' | 'after'; remaining: number } | null = null
  let failNextAttach: Error | null = null
  let beforeNextAttach: (() => Promise<void>) | null = null
  const raw = {
    connectedListeners: new Set<() => void>(),
    isConnected: () => true,
    ensureConnected: async () => {},
    ensureConnectedWithin: async () => {},
    getAuthenticatedConnectionGeneration: () => 1,
    getDaemonIdentity: () => ({
      providerRelay: true,
      providerRelayKeep: true,
      pid: process.pid,
      startedAtMs: 1,
      launchNonce: instance
    }),
    onEvent: (listener: (raw: unknown) => void) => {
      eventListeners.add(listener)
      return () => eventListeners.delete(listener)
    },
    onConnectionClosed: () => () => {},
    onDisconnected: () => () => {},
    request: async (type: string, payload?: Record<string, unknown>) => {
      switch (type) {
        case 'relayAttach':
          if (beforeNextAttach) {
            const hook = beforeNextAttach
            beforeNextAttach = null
            await hook()
          }
          if (failNextAttach) {
            const error = failNextAttach
            failNextAttach = null
            throw error
          }
          return host.attach(
            clientId,
            { socket: stream },
            payload?.relayId,
            payload?.fromSeq,
            payload?.policy,
            payload?.kept
          )
        case 'relayAck':
          return host.ack(clientId, payload?.relayId, payload?.seq, payload?.keepFrom, payload)
        case 'relayClose':
          return { closed: await host.close(payload?.relayId, payload?.grace) }
        case 'relayDetach':
          if (failNextDetach?.mode === 'before') {
            failNextDetach =
              failNextDetach.remaining > 1
                ? { mode: 'before', remaining: failNextDetach.remaining - 1 }
                : null
            throw new Error('detach timed out before daemon')
          }
          await host.detach(clientId, payload?.relayId, payload?.policy)
          if (failNextDetach?.mode === 'after') {
            failNextDetach =
              failNextDetach.remaining > 1
                ? { mode: 'after', remaining: failNextDetach.remaining - 1 }
                : null
            throw new Error('detach reply timed out after daemon detached')
          }
          return {}
        case 'relayList': {
          relayListCalls += 1
          options.onRelayList?.(relayListCalls)
          if (options.legacyUnfilteredList) {
            return {
              ...host.list(undefined, undefined, false, clientId),
              daemonInstance: instance
            }
          }
          return {
            ...host.list(
              Array.isArray(payload?.relayIds) ? payload.relayIds : undefined,
              payload?.chatKeys,
              false,
              clientId
            ),
            daemonInstance: instance,
            listsChats: true as const,
            closesFinishedRelays: true as const
          }
        }
        default:
          return {}
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test implements the DaemonClient surface used by ProviderRelayChannel.
  const client = raw as unknown as DaemonClient
  installProviderRelayRoute({
    current: async () => client,
    all: async () => [client],
    appVersion: '1.4.291',
    idleStopMs: () => null
  })
  return {
    dir,
    host,
    client,
    relayListCalls: () => relayListCalls,
    failNextDetachOnce: (mode: 'before' | 'after' = 'before', count = 1) => {
      failNextDetach = { mode, remaining: count }
    },
    failNextAttachOnce: (error: Error) => {
      failNextAttach = error
    },
    onBeforeNextAttach: (hook: () => Promise<void>) => {
      beforeNextAttach = hook
    }
  }
}

function relayedRecord(
  sessionId: string,
  relayId: string,
  spawnToken: string
): ProviderRelayRunRecord {
  return {
    sessionId,
    provider: 'codex',
    location: { executionHostId: LOCAL_EXECUTION_HOST_ID },
    lastRunPlacement: {
      fence: 1,
      kind: 'relayed',
      daemon: { instance: INSTANCE, pid: process.pid, startedAtMs: 1 },
      relayId,
      agent: {
        hostId: LOCAL_EXECUTION_HOST_ID,
        pid: 42_571,
        processStartTimeMs: 1,
        spawnToken
      }
    }
  }
}

async function spawnSharedRelay(
  host: ProviderRelayHost,
  dir: string,
  poolKey: string
): Promise<string> {
  const spawned = await host.spawn(
    {
      command: '/usr/bin/codex',
      args: ['app-server'],
      cwd: dir,
      env: {},
      ownerExecutable: '/usr/local/bin/orca-provider-exec'
    },
    poolKey,
    undefined,
    CODEX_SHARED_RELAY_AGENT
  )
  expect('relayId' in spawned).toBe(true)
  if (!('relayId' in spawned)) {
    throw new Error('expected relayId')
  }
  return spawned.relayId
}

afterEach(async () => {
  installProviderRelayRunGate(null)
  installProviderRelayRoute(null)
  for (const key of chatKeys.splice(0)) {
    forgetListedProviderRelayChat(key)
    forgetProviderRelayRunVerdict(key)
  }
  await Promise.all(hosts.splice(0).map((host) => host.dispose()))
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('shared Codex relay reconnect and ownership invariants', () => {
  it('reclaims a shared Codex relay after failed live hand-back detach only when daemon verifies caller ownership and fences older placements on refusal', async () => {
    const sessionId = `chat-codex-shared-detach-${Date.now()}`
    const poolKey = `codex-pool:key:${sessionId}`
    chatKeys.push(sessionId, poolKey)
    const { dir, host, client, failNextDetachOnce } = await createSharedRelayHarness(
      'orca-relay-shared-detach-'
    )
    const relayId = await spawnSharedRelay(host, dir, poolKey)
    const record = relayedRecord(sessionId, relayId, 'tok-shared-detach')
    installProviderRelayRunGate((key) =>
      key === sessionId
        ? providerRelayRunLiveness(record, { fresh: true })
        : Promise.resolve('gone')
    )

    const attachFromGate = async () => {
      const gate = await codexPooledRunGate(sessionId)
      expect(gate?.info.relayId).toBe(relayId)
      const attached = await launchRelayedProviderProcess(
        { command: '/usr/bin/codex', args: ['app-server'], cwd: dir },
        {
          chatKey: poolKey,
          markers: { agent: CODEX_SHARED_RELAY_AGENT, markers: [] },
          attach: gate!
        }
      )
      expect(attached?.reattached).toBe(true)
    }

    await attachFromGate()

    // Case 1a: a single transient detach RPC failure retries once and detaches cleanly on the daemon (covers older daemons too).
    failNextDetachOnce('before', 1)
    await expect(
      detachProviderRelayToDaemon(poolKey, () => null, { idleStopMs: 60_000, forgettable: [] })
    ).resolves.toBe(true)
    expect(host.list([relayId], undefined, false, 'client-1').relays[0].attached).toBe(false)

    await attachFromGate()

    // Case 1b: both detach RPC attempts fail BEFORE reaching daemon -> daemon reports attached=true & attachedByCaller=true.
    // This client reclaims its own shared relay instead of refusing as heldByOther, without leaking poolKey into listed.
    failNextDetachOnce('before', 2)
    await expect(
      detachProviderRelayToDaemon(poolKey, () => null, { idleStopMs: 60_000, forgettable: [] })
    ).resolves.toBe(true)
    expect(host.list([relayId], undefined, false, 'client-1').relays[0]).toMatchObject({
      attached: true,
      attachedByCaller: true
    })
    expect(keptProviderRelay(poolKey)).toBeUndefined()

    await attachFromGate()

    // Case 2a: a full listing cached while attached carries attachedByCaller: true; hand-back must invalidate it
    // so once another app attaches, even a non-fresh liveness ask queries fresh instead of reusing stale ownership.
    const cachedListing = await listProviderRelayInstance(client, INSTANCE, true)
    expect(cachedListing?.get(relayId)).toMatchObject({
      attached: true,
      attachedByCaller: true
    })
    failNextDetachOnce('after', 1)
    await detachProviderRelayToDaemon(poolKey, () => null, { idleStopMs: 60_000, forgettable: [] })
    await host.attach('other-app', { socket: new PassThrough() }, relayId, 0)
    expect(host.list([relayId], undefined, false, 'client-1').relays[0]).toMatchObject({
      attached: true
    })
    expect(
      host.list([relayId], undefined, false, 'client-1').relays[0].attachedByCaller
    ).toBeUndefined()
    expect(await providerRelayRunLiveness(record)).toBe('kept')
    expect(keptProviderRelay(sessionId)).toBeUndefined()

    // Case 2b: if a row was placed while free and another app later attaches, a fresh run gate MUST clear it and refuse.
    await host.detach('other-app', relayId)
    expect(await providerRelayRunLiveness(record, { fresh: true })).toBe('kept')
    expect(keptProviderRelay(sessionId)?.info.relayId).toBe(relayId)
    await host.attach('other-app', { socket: new PassThrough() }, relayId, 0)
    await expect(codexPooledRunGate(sessionId)).rejects.toBeInstanceOf(
      KeptProviderRelayUnreachableError
    )
    expect(keptProviderRelay(sessionId)).toBeUndefined()

    // Case 3: an older in-flight ask must not republish a stale row after a newer ask observed heldByOther.
    // Ordering the refusal before placeKeptProviderRelay forces fenceOlderProviderRelayRunPlacements to block it.
    const olderAsk = beginProviderRelayRunAsk(sessionId)
    expect(await providerRelayRunLiveness(record, { fresh: true })).toBe('kept')
    await placeKeptProviderRelay(
      sessionId,
      {
        channel: providerRelayChannel(client),
        info: { ...host.list([relayId]).relays[0], agent: 'codex-app-server', attached: false },
        daemonInstance: INSTANCE,
        reportsOutputEnded: true
      },
      olderAsk
    )
    noteProviderRelayRunVerdict(sessionId, olderAsk, 'kept')
    expect(keptProviderRelay(sessionId)).toBeUndefined()
  })

  it('settles a kept shared Codex relay that exits between run gate and attach instead of failing unreachable', async () => {
    const sessionId = `chat-codex-shared-exit-race-${Date.now()}`
    const poolKey = `codex-pool:key:${sessionId}`
    chatKeys.push(sessionId, poolKey)
    const { dir, host, failNextAttachOnce, onBeforeNextAttach } = await createSharedRelayHarness(
      'orca-relay-shared-exit-race-',
      [
        // Case 1: relay closes cleanly and disappears right before relayAttach -> 'Relay not found'.
        { root: 'exited', tree: 'exited' },
        // Case 2: relay exits with treeCloseUnproven right before relayAttach -> attach.exit !== null,
        // then retry close inside codexPooledRunGate proves tree exit -> settles to null.
        { root: 'exited', tree: 'live' },
        { root: 'exited', tree: 'exited' }
      ]
    )
    const keptServers = new CodexKeptServers({
      track: (server) => server,
      freed: () => {},
      sweep: () => undefined
    })
    const spec = {
      key: 'key',
      launch: { command: '/usr/bin/codex', args: [], cwd: dir },
      chatEnv: {}
    }

    // 1. Relay closes and disappears between codexPooledRunGate and relayAttach ('Relay not found').
    const relayId1 = await spawnSharedRelay(host, dir, poolKey)
    const record1 = relayedRecord(sessionId, relayId1, 'tok-shared-race-1')
    installProviderRelayRunGate((key) =>
      key === sessionId
        ? providerRelayRunLiveness(record1, { fresh: true })
        : Promise.resolve('gone')
    )
    onBeforeNextAttach(async () => {
      await host.close(relayId1, undefined)
    })
    await expect(
      keptServers.serverFor(
        sessionId,
        {
          relayId: relayId1,
          daemon: { instance: INSTANCE, pid: process.pid, startedAtMs: 1 },
          workload: 'lease-1'
        },
        spec
      )
    ).resolves.toBeNull()
    expect(host.list([relayId1]).relays).toHaveLength(0)

    // 2. Relay exits (retained with treeCloseUnproven) right before relayAttach (attach.exit !== null).
    const relayId2 = await spawnSharedRelay(host, dir, `${poolKey}-2`)
    const record2 = relayedRecord(sessionId, relayId2, 'tok-shared-race-2')
    installProviderRelayRunGate((key) =>
      key === sessionId
        ? providerRelayRunLiveness(record2, { fresh: true })
        : Promise.resolve('gone')
    )
    onBeforeNextAttach(async () => {
      await host.close(relayId2, undefined)
    })
    await expect(
      keptServers.serverFor(
        sessionId,
        {
          relayId: relayId2,
          daemon: { instance: INSTANCE, pid: process.pid, startedAtMs: 1 },
          workload: 'lease-2'
        },
        spec
      )
    ).resolves.toBeNull()
    expect(host.list([relayId2]).relays).toHaveLength(0)

    // 3. An unproven attach failure (timeout) on a live relay still fails closed.
    const relayId3 = await spawnSharedRelay(host, dir, `${poolKey}-3`)
    const record3 = relayedRecord(sessionId, relayId3, 'tok-shared-race-3')
    installProviderRelayRunGate((key) =>
      key === sessionId
        ? providerRelayRunLiveness(record3, { fresh: true })
        : Promise.resolve('gone')
    )
    failNextAttachOnce(new Error('attach rpc timed out'))
    await expect(
      keptServers.serverFor(
        sessionId,
        {
          relayId: relayId3,
          daemon: { instance: INSTANCE, pid: process.pid, startedAtMs: 1 },
          workload: 'lease-3'
        },
        spec
      )
    ).rejects.toBeInstanceOf(KeptProviderRelayUnreachableError)
  })

  it('reclaims a dedicated Codex relay after a failed keep() hand-back detach while keeping active local and other-client guards intact', async () => {
    const sessionId = `chat-codex-dedicated-detach-${Date.now()}`
    chatKeys.push(sessionId)
    const { dir, host, client, failNextDetachOnce } = await createSharedRelayHarness(
      'orca-relay-dedicated-detach-'
    )
    const spawned = await host.spawn(
      {
        command: '/usr/bin/codex',
        args: ['app-server'],
        cwd: dir,
        env: {},
        ownerExecutable: '/usr/local/bin/orca-provider-exec'
      },
      sessionId,
      undefined,
      CODEX_RELAY_AGENT
    )
    expect('relayId' in spawned).toBe(true)
    if (!('relayId' in spawned)) {
      throw new Error('expected relayId')
    }
    const { relayId } = spawned
    const record = relayedRecord(sessionId, relayId, 'tok-dedicated-detach')
    installProviderRelayRunGate((key) =>
      key === sessionId
        ? providerRelayRunLiveness(record, { fresh: true })
        : Promise.resolve('gone')
    )

    const reattach = () =>
      launchRelayedProviderProcess(
        { command: '/usr/bin/codex', args: ['app-server'], cwd: dir },
        { chatKey: sessionId, markers: { agent: CODEX_RELAY_AGENT, markers: [] } }
      )

    const first = await reattach()
    expect(first?.reattached).toBe(true)

    // While actively attached locally, liveness does not place it in `listed` to be stolen mid-flight.
    expect(await providerRelayRunLiveness(record, { fresh: true })).toBe('kept')
    expect(keptProviderRelay(sessionId)).toBeUndefined()

    // Cache a full listing while attached (carries attachedByCaller: true).
    const cached = await listProviderRelayInstance(client, INSTANCE, true)
    expect(cached?.get(relayId)).toMatchObject({ attached: true, attachedByCaller: true })

    // Both detach RPC attempts fail during keep() -> daemon still reports attached=true & attachedByCaller=true,
    // while this client unbound locally. Next retry must reclaim instead of throwing unreachable.
    failNextDetachOnce('before', 2)
    await first?.keep?.()
    expect(host.list([relayId], undefined, false, 'client-1').relays[0]).toMatchObject({
      attached: true,
      attachedByCaller: true
    })
    const reclaimed = await reattach()
    expect(reclaimed?.reattached).toBe(true)

    // After a clean hand-back, lookup cache invalidation prevents stale attachedByCaller reuse if another app takes over.
    await reclaimed?.keep?.()
    await host.attach('other-app', { socket: new PassThrough() }, relayId, 0)
    expect(await providerRelayRunLiveness(record)).toBe('kept')
    expect(keptProviderRelay(sessionId)).toBeUndefined()
    await expect(reattach()).rejects.toBeInstanceOf(KeptProviderRelayUnreachableError)
  })

  it('scopes relay lookup invalidation so unrelated exits neither drop healthy lookups nor churn older-daemon caches', async () => {
    const legacyInstance = `legacy-scoped-${Date.now()}`
    const { dir, host, client, relayListCalls } = await createSharedRelayHarness(
      'orca-relay-scoped-invalidation-',
      undefined,
      {
        instance: legacyInstance,
        legacyUnfilteredList: true,
        onRelayList: (count) => {
          // Simulate two unrelated dedicated exits on another daemon start mid-flight.
          if (count === 1) {
            invalidateProviderRelayLookup('other-daemon-instance', 'r-other-1')
            invalidateProviderRelayLookup('other-daemon-instance', 'r-other-2')
          }
        }
      }
    )
    const spawnDedicated = async (chatKey: string) => {
      chatKeys.push(chatKey)
      const spawned = await host.spawn(
        {
          command: '/usr/bin/codex',
          args: ['app-server'],
          cwd: dir,
          env: {},
          ownerExecutable: '/usr/local/bin/orca-provider-exec'
        },
        chatKey,
        undefined,
        CODEX_RELAY_AGENT
      )
      if (!('relayId' in spawned)) {
        throw new Error('expected relayId')
      }
      return spawned.relayId
    }
    const relayA = await spawnDedicated(`chat-legacy-a-${Date.now()}`)
    const relayB = await spawnDedicated(`chat-legacy-b-${Date.now()}`)

    const firstA = await lookupProviderRelayInstance(client, legacyInstance, relayA)
    expect(firstA?.info?.relayId).toBe(relayA)
    expect(relayListCalls()).toBe(1)

    // Invalidating relayA keeps relayB's cached row reusable on an older daemon (0 extra RPCs).
    invalidateProviderRelayLookup(legacyInstance, relayA)
    const cachedB = await lookupProviderRelayInstance(client, legacyInstance, relayB)
    expect(cachedB?.info?.relayId).toBe(relayB)
    expect(relayListCalls()).toBe(1)

    // Invalidated relayA itself bypasses the stale entry and refreshes once.
    const refreshedA = await lookupProviderRelayInstance(client, legacyInstance, relayA)
    expect(refreshedA?.info?.relayId).toBe(relayA)
    expect(relayListCalls()).toBe(2)

    // A relay handed back while a full listing is in flight must stay in the returned full map
    // (for launch grant discovery), while targeted ownership lookups still bypass the stale entry.
    const fullInstance = 'full-listing-invalidation-57881'
    let fullRelayA = ''
    const fullHarness = await createSharedRelayHarness(
      'orca-relay-full-listing-handback-',
      undefined,
      {
        instance: fullInstance,
        onRelayList: (count) => {
          if (count === 1 && fullRelayA) {
            invalidateProviderRelayLookup(fullInstance, fullRelayA)
          }
        }
      }
    )
    const spawnedFull = await fullHarness.host.spawn(
      {
        command: '/usr/bin/codex',
        args: ['app-server'],
        cwd: fullHarness.dir,
        env: {},
        ownerExecutable: '/usr/local/bin/orca-provider-exec'
      },
      'chat-full-grant-57881',
      undefined,
      CODEX_RELAY_AGENT
    )
    if (!('relayId' in spawnedFull)) {
      throw new Error('expected relayId')
    }
    fullRelayA = spawnedFull.relayId
    const fullMap = await listProviderRelayInstance(fullHarness.client, fullInstance, true, true)
    expect(fullMap?.has(fullRelayA)).toBe(true)
    expect(fullHarness.relayListCalls()).toBe(1)

    // Targeted ownership lookup for the invalidated relay still bypasses the stale full listing.
    const freshLookup = await lookupProviderRelayInstance(
      fullHarness.client,
      fullInstance,
      fullRelayA
    )
    expect(freshLookup?.info?.relayId).toBe(fullRelayA)
    expect(fullHarness.relayListCalls()).toBe(2)

    // Evicting >2,048 distinct relay epochs preserves a monotonic watermark so in-flight lookups stay protected.
    const startedAt = currentProviderRelayListingEpoch()
    bumpProviderRelayListingEpoch(legacyInstance, 'r-evicted-target')
    for (let i = 0; i < 2_050; i++) {
      bumpProviderRelayListingEpoch(legacyInstance, `r-overflow-${i}`)
    }
    expect(
      providerRelayListingInvalidatedSince(startedAt, legacyInstance, 'r-evicted-target')
    ).toBe(true)
  })
})

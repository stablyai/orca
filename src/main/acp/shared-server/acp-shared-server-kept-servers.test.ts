import { describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../antigravity/antigravity-acp-launch-spec'
import {
  allocateAcpKeptTempFolder,
  adoptAcpKeptTempFolderForRelay
} from '../launch/acp-kept-temp-folders'
import { checkAcpLaunchVersion, takeAcpKeptVersionSkip } from '../launch/acp-launch-version'
import { launchRelayedAcpAgent } from '../process/acp-kept-agent'
import { acpSpecRelays } from '../process/acp-relay-work-markers'
import { acpSharedServerSpec } from './acp-shared-server-key'
import { AcpKeptServers } from './acp-shared-server-kept-servers'
import { AcpSharedServerPool } from './acp-shared-server-pool'
import { checkSharedRelayFrontPin } from './acp-shared-server-start'
import { acpSpecUsesRelay } from '../launch/acp-structured-launch-resolution'
import { pinProviderRelayFront } from '../../provider-relay/provider-relay-front-pins'
import * as appProviderRelays from '../../provider-relay/app-provider-relays'
import * as placedRecords from '../../provider-relay/provider-relay-placed-records'
import * as pooledRuns from '../../provider-relay/provider-relay-pooled-runs'
import * as relayLaunch from './acp-shared-server-relay'
import { acpRelayFloorsBySession } from '../process/acp-relay-turns'
import type { RelayedProviderChild } from '../../provider-relay/relayed-provider-child'
import type { AcpSharedServerProcess } from './acp-shared-server-types'

function fakeRelayedChild(
  relayId: string,
  chatKey: string,
  sessions: string[],
  options?: { failNextClose?: Set<string> }
) {
  let currentSeq = 0
  const stdout = Object.assign(new PassThrough(), {
    relayRecords: {
      claim: () => {},
      taken: () => {},
      uncounted: () => {},
      seq: () => currentSeq
    }
  })
  const stdin = new PassThrough()
  const stderr = new PassThrough()
  const initLine = JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    result: {
      protocolVersion: 1,
      agentInfo: { name: 'antigravity-acp', version: '1.5.25' },
      agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {}, close: {} } }
    }
  })
  const keptLines = new Map<number, string>()
  const keptMeta: { seq: number; name: string }[] = []
  let seqCursor = 1
  keptLines.set(seqCursor, initLine)
  keptMeta.push({ seq: seqCursor++, name: 'a:initialize' })
  for (const sid of sessions) {
    const startLine = JSON.stringify({
      jsonrpc: '2.0',
      id: seqCursor,
      result: { sessionId: sid }
    })
    keptLines.set(seqCursor, startLine)
    keptMeta.push({ seq: seqCursor++, name: `a:session/new:${sid}` })
  }
  currentSeq = seqCursor
  const child = Object.assign(new EventEmitter(), {
    pid: 4242,
    relayId,
    attachedFrom: 0,
    stdout,
    stdin,
    stderr,
    exited: null,
    handedOff: false,
    initializeLine: initLine,
    attachResult: {
      maxClientRequestId: 50,
      kept: keptMeta,
      outstanding: sessions.map((sid, i) => ({
        id: 10 + i,
        method: 'session/prompt',
        sessionId: sid
      }))
    },
    kept: {
      at: (seq: number) => {
        const line = keptLines.get(seq)
        return line ? [line] : []
      },
      drop: vi.fn()
    },
    settle: vi.fn().mockResolvedValue(undefined),
    releaseOutput: vi.fn(),
    replayAcked: () => false,
    dropHeldOutput: vi.fn(),
    noteOwnerExited: vi.fn()
  })
  const closeCalls: string[] = []
  stdin.on('data', (chunk) => {
    for (const line of String(chunk).split('\n').filter(Boolean)) {
      const parsed: unknown = JSON.parse(line)
      if (typeof parsed !== 'object' || parsed === null) {
        continue
      }
      const id = 'id' in parsed && typeof parsed.id === 'number' ? parsed.id : undefined
      const method =
        'method' in parsed && typeof parsed.method === 'string' ? parsed.method : undefined
      const params =
        'params' in parsed && typeof parsed.params === 'object' && parsed.params !== null
          ? parsed.params
          : null
      if (method === 'session/close' && id !== undefined) {
        const sid =
          params && 'sessionId' in params && typeof params.sessionId === 'string'
            ? params.sessionId
            : ''
        if (sid) {
          closeCalls.push(sid)
        }
        if (sid && options?.failNextClose?.delete(sid)) {
          stdout.write(
            `${JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32000, message: 'busy' } })}\n`
          )
        } else {
          stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, result: {} })}\n`)
        }
      }
    }
  })
  const exitListeners = new Set<
    (exit: {
      code: number | null
      signal: NodeJS.Signals | null
      processless: boolean
      outcomeLost?: true
    }) => void
  >()
  let rootVerdict: 'live' | 'exited' = 'live'
  let exitStatus: {
    code: number | null
    signal: NodeJS.Signals | null
    processless: boolean
    outcomeLost?: true
  } | null = null
  const managed: AcpSharedServerProcess = {
    child,
    get rootVerdict() {
      return rootVerdict
    },
    spawnAbsence: null,
    get lastCloseResult() {
      return rootVerdict === 'exited' ? { root: 'exited' as const, tree: 'exited' as const } : null
    },
    get exitStatus() {
      return exitStatus
    },
    stderrTail: () => '',
    onExit: (listener) => {
      exitListeners.add(listener)
    },
    close: async () => ({ root: 'exited', tree: 'exited' })
  }
  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double implements the RelayedProviderChild fields exercised by AcpSharedServerKeep.
    child: child as unknown as RelayedProviderChild,
    managed,
    closeCalls,
    chatKey,
    triggerCrash: (outcomeLost = false) => {
      rootVerdict = 'exited'
      exitStatus = outcomeLost
        ? { code: null, signal: null, processless: false, outcomeLost: true }
        : { code: null, signal: 'SIGKILL', processless: false }
      for (const listener of exitListeners) {
        listener(exitStatus)
      }
      stdout.end()
    }
  }
}

describe('AcpKeptServers review and audit invariants', () => {
  it('preserves skipped-version mark for pooled Antigravity instead of consuming it in launchRelayedAcpAgent', async () => {
    const spy = vi.spyOn(appProviderRelays, 'keptRunningProviderRelayPid').mockReturnValue(9999)
    try {
      const chatId = 'chat-version-skip-pooled'
      const check = await checkAcpLaunchVersion(
        ANTIGRAVITY_LAUNCH_SPEC,
        { command: 'agy', prefixArgs: [], cwd: '/tmp', env: {}, chat: chatId },
        false
      )
      expect(check.version).toBeNull()
      const res = await launchRelayedAcpAgent(
        {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: launchRelayedAcpAgent returns null immediately for pooled specs before reading acquire.
          acquire: { identity: { sessionId: chatId } } as never,
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: launchRelayedAcpAgent only reads deps.spec before returning null.
          deps: { spec: ANTIGRAVITY_LAUNCH_SPEC } as never,
          abandoned: () => false
        },
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: launchRelayedAcpAgent returns null before reading other launch fields.
        { spec: ANTIGRAVITY_LAUNCH_SPEC, fullAccess: false, toolFree: false } as never,
        { command: 'agy', args: ['acp'], cwd: '/tmp', env: {} }
      )
      expect(res).toBeNull()
      expect(takeAcpKeptVersionSkip(chatId)).toBe(true)
    } finally {
      spy.mockRestore()
    }
  })

  it('persists serverKey in kept temp folder owner so reattach recovers the versioned pool key', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-kept-key-'))
    try {
      const folder = await allocateAcpKeptTempFolder({
        dataDirectory: dir,
        agent: 'antigravity',
        poolKey: 'acct-hash',
        serverKey: 'canonical-versioned-key',
        daemon: { instance: 'daemon-1', pid: 123, startedAtMs: 1000 }
      })
      await folder.updateOwner({ relayId: 'relay-key-1' })
      await folder.removeIfProvenExited(false)

      const adopted = await adoptAcpKeptTempFolderForRelay({
        dataDirectory: dir,
        agent: 'antigravity',
        poolKey: 'acct-hash',
        relayId: 'relay-key-1',
        daemonInstance: 'daemon-1'
      })
      expect(adopted?.currentOwner().serverKey).toBe('canonical-versioned-key')
      await adopted?.removeIfProvenExited(true)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('does not pin a daemon tool front for pooled Antigravity launches', () => {
    expect(acpSpecRelays(ANTIGRAVITY_LAUNCH_SPEC)).toBe(false)
    expect(acpSpecUsesRelay(ANTIGRAVITY_LAUNCH_SPEC)).toBe(
      process.platform !== 'win32' && appProviderRelays.providerRelayRouteInstalled()
    )
    const chatId = 'chat-front-pin-check'
    pinProviderRelayFront(chatId, null)
    expect(() =>
      checkSharedRelayFrontPin(true, {
        sessionId: chatId,
        launch: { command: 'agy', args: ['acp'], cwd: '/tmp', env: {} }
      })
    ).not.toThrow()
    pinProviderRelayFront({ chatKey: chatId }, 'daemon-front-1')
    expect(() =>
      checkSharedRelayFrontPin(true, {
        sessionId: chatId,
        launch: { command: 'agy', args: ['acp'], cwd: '/tmp', env: {} }
      })
    ).toThrow()
    pinProviderRelayFront(chatId, null)
  })

  it('rejects stale-login kept opens, frees idle servers on claim failure, closes unopened sessions on delete, and ends parts on crash', async () => {
    const relayId = 'relay-shared-audit-1'
    const daemon = { instance: 'd1', pid: 1, startedAtMs: 1 }
    const run = { relayId, daemon, workload: 'wl-b' }
    const fake = fakeRelayedChild(relayId, 'acp-shared:antigravity:attempt-1', ['sid-a', 'sid-b'])
    const launchSpy = vi.spyOn(relayLaunch, 'launchRelayedSharedServerProcess').mockResolvedValue({
      kind: 'relayed',
      managed: fake.managed,
      child: fake.child,
      chatKey: fake.chatKey,
      reattached: true,
      floors: acpRelayFloorsBySession(false),
      setDurable: () => {},
      placement: { kind: 'relayed', relayId, daemon },
      serverKey: 'canonical-key-1',
      adoptOwner: () => {}
    })
    const runOfSpy = vi.spyOn(pooledRuns, 'pooledRelayRunOf').mockReturnValue(run)
    const gateSpy = vi.spyOn(pooledRuns, 'pooledRelayRunGate').mockResolvedValue(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double supplies only the relay metadata read by AcpKeptServers.reattach.
      { info: { relayId, chatKey: fake.chatKey }, channel: {} } as never
    )
    const endPartSpy = vi
      .spyOn(placedRecords, 'endProviderRelayPooledRunPart')
      .mockResolvedValue(undefined)
    const freed = vi.fn()
    const stopped = vi.fn()
    const registered: string[] = []
    try {
      const kept = new AcpKeptServers({
        isClosed: () => false,
        register: (s) => void registered.push(s.spec.key),
        remove: () => {},
        stopServer: stopped,
        poolConfig: { relayOwnership: true },
        serverHooks: { onFreed: freed }
      })
      const spec = await acpSharedServerSpec({
        launch: { command: 'agy', args: ['acp'], cwd: '/tmp', env: {} }
      })
      await expect(
        kept.resolveForOpen(
          spec,
          {
            agent: 'antigravity',
            dataDirectory: '/tmp',
            launch: spec.launch,
            options: {},
            sessionId: 'chat-missing',
            resumeSessionId: 'sid-does-not-exist'
          },
          () => {},
          () => true
        )
      ).rejects.toThrow('agent_kept_running_unrestorable')
      expect(registered).toEqual(['canonical-key-1'])
      expect(freed).toHaveBeenCalledTimes(1)

      const stale = await kept.resolveForOpen(
        spec,
        {
          agent: 'antigravity',
          dataDirectory: '/tmp',
          launch: spec.launch,
          options: {},
          sessionId: 'chat-a',
          resumeSessionId: 'sid-a'
        },
        () => {},
        () => false
      )
      expect(stale).toEqual({ kind: 'stale' })
      expect(fake.closeCalls).toContain('sid-a')
      expect(freed).toHaveBeenCalledTimes(2)

      const deleted = await kept.stopKeptChat({
        sessionId: 'chat-b',
        run,
        providerSessionId: 'sid-b',
        dataDirectory: '/tmp'
      })
      expect(deleted).toBe(true)
      expect(fake.closeCalls).toContain('sid-b')
      expect(freed).toHaveBeenCalledTimes(3)

      const [server] = Array.from(kept.allServers())
      expect(server).toBeDefined()
      const lease = server!.attachLease({}, { sessionId: 'chat-crash', workload: 'wl-crash' })
      expect(lease.leaseId).toBe('wl-crash')
      fake.triggerCrash()
      await vi.waitFor(() => {
        expect(endPartSpy).toHaveBeenCalledWith('chat-crash', 'wl-crash')
      })
    } finally {
      launchSpy.mockRestore()
      runOfSpy.mockRestore()
      gateSpy.mockRestore()
      endPartSpy.mockRestore()
    }
  })

  it('retries failed loseSession, isolates delete-only attach from pool/open, and preserves handoff fence', async () => {
    const relayId = 'relay-shared-audit-2'
    const daemon = { instance: 'd2', pid: 2, startedAtMs: 2 }
    const run = { relayId, daemon, workload: 'wl-del' }
    const fake = fakeRelayedChild(relayId, 'acp-shared:antigravity:attempt-2', ['sid-fail'], {
      failNextClose: new Set(['sid-fail'])
    })
    const launchSpy = vi.spyOn(relayLaunch, 'launchRelayedSharedServerProcess').mockResolvedValue({
      kind: 'relayed',
      managed: fake.managed,
      child: fake.child,
      chatKey: fake.chatKey,
      reattached: true,
      floors: acpRelayFloorsBySession(false),
      setDurable: () => {},
      placement: { kind: 'relayed', relayId, daemon },
      serverKey: 'canonical-key-should-not-register',
      adoptOwner: () => {}
    })
    const gateSpy = vi.spyOn(pooledRuns, 'pooledRelayRunGate').mockResolvedValue(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double supplies only the relay metadata read by AcpKeptServers.reattach.
      { info: { relayId, chatKey: fake.chatKey }, channel: {} } as never
    )
    const endPartSpy = vi
      .spyOn(placedRecords, 'endProviderRelayPooledRunPart')
      .mockResolvedValue(undefined)
    const registered: string[] = []
    const stopped = vi.fn()
    try {
      const kept = new AcpKeptServers({
        isClosed: () => false,
        register: (s) => void registered.push(s.spec.key),
        remove: () => {},
        stopServer: stopped,
        poolConfig: { relayOwnership: true },
        serverHooks: { onFreed: () => {} }
      })
      const first = await kept.stopKeptChat({
        sessionId: 'chat-fail',
        run,
        providerSessionId: 'sid-fail',
        dataDirectory: '/tmp'
      })
      expect(first).toBe(false)
      expect(registered).toEqual([])
      expect(Array.from(kept.allServers())).toEqual([])

      // Retry on a live server when a sibling lease keeps it alive must retry session/close.
      const fake2 = fakeRelayedChild(
        relayId,
        'acp-shared:antigravity:attempt-3',
        ['sid-r', 'sid-sib'],
        { failNextClose: new Set(['sid-r']) }
      )
      launchSpy.mockResolvedValueOnce({
        kind: 'relayed',
        managed: fake2.managed,
        child: fake2.child,
        chatKey: fake2.chatKey,
        reattached: true,
        floors: acpRelayFloorsBySession(false),
        setDurable: () => {},
        placement: { kind: 'relayed', relayId, daemon },
        serverKey: 'canonical-key-live',
        adoptOwner: () => {}
      })
      const runOfSpy = vi.spyOn(pooledRuns, 'pooledRelayRunOf').mockReturnValue(run)
      try {
        const spec = await acpSharedServerSpec({
          launch: { command: 'agy', args: ['acp'], cwd: '/tmp', env: {} }
        })
        const opened = await kept.resolveForOpen(
          spec,
          {
            agent: 'antigravity',
            dataDirectory: '/tmp',
            launch: spec.launch,
            options: {},
            sessionId: 'chat-sib',
            resumeSessionId: 'sid-sib'
          },
          () => {},
          () => true
        )
        expect(opened?.kind).toBe('kept')
        if (opened?.kind === 'kept') {
          expect(await opened.server.keep!.loseSession('sid-r')).toBe(false)
          expect(opened.server.keep!.keepsUnopenedWork()).toBe(true)
          expect(await opened.server.keep!.loseSession('sid-r')).toBe(true)
          expect(fake2.closeCalls.filter((s) => s === 'sid-r')).toHaveLength(2)
        }
      } finally {
        runOfSpy.mockRestore()
      }
      expect(stopped).toHaveBeenCalled()
    } finally {
      launchSpy.mockRestore()
      gateSpy.mockRestore()
      endPartSpy.mockRestore()
    }
  })

  it('preserves pooled run placement when a relayed ACP server exits with outcomeLost (#54426)', async () => {
    const relayId = 'relay-unproven-1'
    const daemon = {
      runtimeDir: '/tmp/d',
      protocolVersion: 70,
      instance: 'inst-u1',
      pid: 1001,
      startedAtMs: 1000
    }
    const run = { relayId, daemon, workload: 'w-u1' }
    const fake = fakeRelayedChild(relayId, 'acp-shared:antigravity:attempt-unproven', ['sid-u1'])
    const launchSpy = vi.spyOn(relayLaunch, 'launchRelayedSharedServerProcess').mockResolvedValue({
      kind: 'relayed',
      managed: fake.managed,
      child: fake.child,
      chatKey: fake.chatKey,
      reattached: true,
      floors: acpRelayFloorsBySession(false),
      setDurable: () => {},
      placement: { kind: 'relayed', relayId, daemon },
      serverKey: 'canonical-key-unproven',
      adoptOwner: () => {}
    })
    const gateSpy = vi.spyOn(pooledRuns, 'pooledRelayRunGate').mockResolvedValue(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double supplies only the relay metadata read by AcpKeptServers.reattach.
      { info: { relayId, chatKey: fake.chatKey }, channel: {} } as never
    )
    const runOfSpy = vi.spyOn(pooledRuns, 'pooledRelayRunOf').mockReturnValue(run)
    const endPartSpy = vi
      .spyOn(placedRecords, 'endProviderRelayPooledRunPart')
      .mockResolvedValue(undefined)
    try {
      const kept = new AcpKeptServers({
        isClosed: () => false,
        register: () => {},
        remove: () => {},
        stopServer: () => {},
        poolConfig: { relayOwnership: true },
        serverHooks: { onFreed: () => {} }
      })
      const spec = await acpSharedServerSpec({
        launch: { command: 'agy', args: ['acp'], cwd: '/tmp', env: {} }
      })
      const opened = await kept.resolveForOpen(
        spec,
        {
          agent: 'antigravity',
          dataDirectory: '/tmp',
          launch: spec.launch,
          options: {},
          sessionId: 'chat-unproven',
          resumeSessionId: 'sid-u1'
        },
        () => {},
        () => true
      )
      expect(opened?.kind).toBe('kept')
      if (opened?.kind === 'kept') {
        opened.server.attachLease(
          {},
          {
            sessionId: 'chat-unproven',
            kept: opened.keptSession,
            workload: opened.workload,
            restored: true,
            claimedSessionId: 'sid-u1'
          }
        )
        const exited = Promise.withResolvers<void>()
        opened.server.onExit(() => exited.resolve())
        fake.triggerCrash(true)
        await exited.promise
        expect(opened.server.keep!.endedChats.has('chat-unproven')).toBe(false)
        expect(endPartSpy).not.toHaveBeenCalled()
      }
    } finally {
      launchSpy.mockRestore()
      gateSpy.mockRestore()
      runOfSpy.mockRestore()
      endPartSpy.mockRestore()
    }
  })

  it('tracks allServers in pool retirement so overwritten keys are still drained on login switch', () => {
    const pool = new AcpSharedServerPool({ relayOwnership: true })
    expect(Array.from(pool.kept.allServers())).toEqual([])
  })
})

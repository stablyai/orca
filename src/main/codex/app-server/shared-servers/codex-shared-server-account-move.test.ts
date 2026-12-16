import * as processScan from './codex-shared-lease-process-scan'
import type * as CodexRelay from '../codex-app-server-relay'
import { withProviderRelayRebind } from '../../../provider-relay/provider-relay-kept-rebind'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE } from '../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import { activeProviderContext } from '../../../../shared/agent-session/conversation-context/agent-session-provider-context'
import { agentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { codexConnectionOpener } from '../../structured/acquisition/codex-structured-connection-opener'
import { CodexStructuredSessionAdapter } from '../../structured/session-lifecycle/codex-structured-session-adapter'
import type { CodexStructuredSessionAdapterDeps } from '../../structured/session-lifecycle/codex-structured-session-state'
import { CODEX_STRUCTURED_AGENT } from '../../structured/launch/codex-structured-agent-definition'
import { codexStructuredLaunchPart } from '../../structured/launch/codex-structured-launch-resolution'
import { composeStructuredLaunch } from '../../../runtime/agent-session/launch/structured-agent-launch-composition'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER
} from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  hostTestAttachParams,
  hostTestOperationId
} from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { appendUsageLimitedTurn } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-usage-limited-turn.test-fixture'
import {
  daemon,
  INSTANCE,
  relay as relayInfo
} from '../../../native-chat/agent-session-wire/host/testing/provider-relay-kept-run.test-fixture'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import {
  installProviderRelayRunGate,
  providerRelayRunLiveness
} from '../../../provider-relay/provider-relay-run-liveness'
import { CodexSharedServerLease } from './codex-shared-server-lease'
import { CodexSharedServer } from './codex-shared-server'
import { installProviderRelayRecords } from '../../../provider-relay/provider-relay-placed-records'
import * as poolModule from './codex-shared-server-pool'
import { CodexSharedServerPool } from './codex-shared-server-pool'
import { CodexKeptWorkActiveError, codexPooledRunOf } from './codex-shared-server-kept-runs'

import { installProviderRelayRoute } from '../../../provider-relay/app-provider-relays'
import { chat, launch } from './codex-shared-server-pool-fixture'
import {
  leaseOf,
  recordScriptedRelayPlacements,
  type ScriptedRelay,
  relayedPool,
  resetScriptedRelays,
  scriptedRelays
} from './codex-shared-server-relayed.test-fixture'

vi.mock('../codex-app-server-relay', async (original) =>
  (await import('./codex-shared-server-relayed.test-fixture')).withScriptedRelay(
    await original<typeof CodexRelay>()
  )
)

const roots: string[] = []

afterEach(async () => {
  installProviderRelayRoute(null)
  installProviderRelayRecords(null)
  installProviderRelayRunGate(null)
  vi.restoreAllMocks()
  resetScriptedRelays()
  vi.unstubAllEnvs()
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

it('separates managed identities with a matching launch key and drops a superseded fresh start', async () => {
  const pool = relayedPool(async () => true)
  const spec = launch()
  const open = (accountId: string) =>
    pool.open(spec, chat().handlers, {
      sessionId: accountId,
      skillRoots: [],
      start: queuedStart,
      launchAccount: { route: 'managed', accountId, codexHome: spec.env.CODEX_HOME }
    })
  const first = leaseOf(await open('A'))
  const second = leaseOf(await open('B'))
  expect(second.launchAccount?.accountId).toBe('B')
  expect(scriptedRelays()).toHaveLength(2)
  const prepared = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let current = true
  const starting = pool.open(
    launch('/fixture/another-home'),
    {},
    {
      sessionId: 'superseded-start',
      skillRoots: [],
      start: { startedFor: 'queued-turn', passive: false, current: () => current },
      freshStart: async () => {
        prepared.resolve()
        await release.promise
        return null
      }
    }
  )
  await prepared.promise
  current = false
  release.resolve()
  await expect(starting).rejects.toThrow('agent_kept_running_unreachable')
  expect(scriptedRelays()).toHaveLength(2)
  await Promise.all([first.close(), second.close()])
})

const queuedStart = { startedFor: 'queued-turn', passive: false, current: () => true }
const codexHome = (path: string) => agentSessionAccountHome(CODEX_STRUCTURED_AGENT, path)
const sibling = 'session-sibling'
const helpers = ['helper', 'grandchild']

function notification(relay: ScriptedRelay, method: string, params: object) {
  relay.channel.emit(JSON.stringify({ jsonrpc: '2.0', method, params }))
}

it.each([
  'delayed sweep',
  'persistent failure',
  'delayed retirement write',
  'detached process',
  'opener account guard'
])(
  'moves a limited chat only after its original workload ends (%s)',
  async (scenario) => {
    const detached = scenario === 'detached process'
    const persistent = scenario === 'persistent failure'
    const delayedWrite = scenario === 'delayed retirement write'
    const root = await mkdtemp(join(tmpdir(), 'orca-codex-account-move-'))
    roots.push(root)
    const A = join(root, 'account-a')
    const B = join(root, 'account-b')
    vi.stubEnv('HOME', join(root, 'home'))
    vi.stubEnv('USERPROFILE', join(root, 'home'))
    vi.stubEnv('CODEX_HOME', '')
    vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'user-data'))
    const write = Promise.withResolvers<void>()
    const rebind = Promise.withResolvers<void>()
    let endWrites = 0
    recordScriptedRelayPlacements()
    const retry = Promise.withResolvers<boolean>()
    let home = A
    let oldWorkload = ''
    let sweeps = 0
    const pool = new CodexSharedServerPool(
      undefined,
      detached
        ? undefined
        : async (_pid, workload) => {
            if (workload !== oldWorkload) {
              return true
            }
            sweeps++
            return (
              delayedWrite || (sweeps !== 1 && (persistent && sweeps === 2 ? false : retry.promise))
            )
          }
    )
    vi.spyOn(poolModule, 'sharedCodexServerPool').mockReturnValue(pool)
    const opens = vi.spyOn(pool, 'open')
    const child = () => rig.host.collaboratorsForTests().sessions.get(SESSION)?.child
    let attached = true
    const client = daemon(INSTANCE, () =>
      scriptedRelays().map(({ child, chatKey }) => ({
        ...relayInfo(child.relayId),
        chatKey,
        agent: 'codex-shared',
        attached
      }))
    )
    installProviderRelayRoute({
      current: async () => client,
      all: async () => [client],
      appVersion: 'test',
      idleStopMs: () => null
    })

    let resolveLaunch: CodexStructuredSessionAdapterDeps['resolveLaunch']
    let host: StructuredAgentSessionHost
    const adapter = new CodexStructuredSessionAdapter({
      resolveLaunch: (input) => resolveLaunch(input),
      sharedServers: () => true,
      onDispatchSettledLate: (outcome) => host.settleLateDispatch(outcome),
      onEvent: (event) => {
        if (event.type === 'options-reported' || (event.type === 'ended' && 'cause' in event)) {
          host.handleAdapterEvent(event)
        }
      },
      readProcessStartTime: async () => 1
    })
    const rig = await createQueuedMessageTestRig({
      attach: { accountHome: { variable: 'CODEX_HOME', path: A } },
      hostDeps: {
        adapter,
        launchAccountHome: async () => ({ variable: 'CODEX_HOME', path: home })
      },
      beforeAttach: (created, root) => {
        host = created
        const store = host.deps.store
        installProviderRelayRecords({
          get: (id) => store.getRecord(id),
          list: () => store.listRecords(),
          endPooledRunPart: async (id, workload) => {
            if (delayedWrite && id === SESSION && workload === oldWorkload && ++endWrites === 1) {
              await write.promise
              throw new Error('retirement write failed')
            }
            await store.updateRecord(id, { kind: 'pooled-run-part-ended', workload })
          }
        })
        const compose = composeStructuredLaunch(
          CODEX_STRUCTURED_AGENT,
          {
            store,
            resolveWorkspacePath: async () => root,
            resolveBaseEnvironment: async () => ({}),
            resolveAgentEnvironment: async () => ({})
          },
          codexStructuredLaunchPart({
            resolveCommand: () => ({ command: '/usr/local/bin/codex', prefixArgs: [] }),
            resolveLaunchArgs: () => [],
            prepareLaunchAccountHome: async () => ({
              route: 'managed',
              home: codexHome(home),
              accountId: home === A ? 'A' : 'B'
            }),
            savedSession: { hasProviderTurn: async () => true }
          })
        )
        resolveLaunch = async (input) => ({
          ...(await compose(input)),
          codexVersion: 'codex-cli 0.167.0'
        })
      }
    })
    const record = () => rig.store.getRecord(SESSION)!
    try {
      await rig.host.setSessionTabVisibility(SESSION, true)
      await eventually(() => expect(child()?.phase).toBe('ready'))
      const old = codexPooledRunOf(SESSION)!
      oldWorkload = old.workload
      const oldFence = record().lease.runtimeFence
      const a = scriptedRelays()[0]!
      const oldLease: unknown = await opens.mock.results[0]?.value
      if (!(oldLease instanceof CodexSharedServerLease)) {
        throw new Error('expected a lease')
      }
      const server = oldLease.host
      if (!(server instanceof CodexSharedServer)) {
        throw new Error('expected a shared server')
      }
      const thread = activeProviderContext(record()).head!.handle.nativeId
      const rollout = (account: string) =>
        join(account, 'sessions', '2026', '12', '16', `rollout-2026-12-16T00-00-00-${thread}.jsonl`)
      const contents = '{"type":"session_meta","payload":{}}\n'
      await mkdir(dirname(rollout(A)), { recursive: true })
      await writeFile(rollout(A), contents)
      const handBack = async () => {
        expect(await server.keep.handToDaemon(null)).toBe(true)
        server.exitedWith(new Error('codex app-server handed back to its daemon'))
        attached = false
        installProviderRelayRunGate(async (id, options) => {
          const placed = rig.store.getRecord(id)
          return placed ? providerRelayRunLiveness(placed, { ...options, fresh: true }) : 'gone'
        })
      }
      if (scenario === 'opener account guard') {
        await handBack()
        await eventually(() => expect(child()).toBeNull())
        const open = (accountId: string, codexHome: string) =>
          codexConnectionOpener(
            { sharedServers: () => true },
            SESSION,
            { launchAccount: { route: 'managed', accountId, codexHome } },
            { start: { ...queuedStart, startedFor: undefined } },
            process.platform,
            () => pool
          )(launch(codexHome), {})
        await expect(open('B', B)).rejects.toMatchObject({ code: 'held-by-other' })
        const same = leaseOf(await open('A', A))
        expect(same.id).toBe(old.workload)
        expect(scriptedRelays()).toHaveLength(1)
        expect(await same.close()).toBe(true)
        return
      }
      const target = { launch: { env: { CODEX_HOME: B } } }
      if (detached) {
        home = B
        await handBack()
        await eventually(() => expect(child()).toBeNull())
        const resolveKept = vi.spyOn(pool.kept, 'serverForDelete')
        const idleTimers = pool['idleTimers'].size
        await expect(
          pool.preparePlacedRun(SESSION, target, { ...queuedStart, startedFor: undefined }, thread)
        ).rejects.toMatchObject({ code: 'held-by-other' })
        expect(resolveKept).not.toHaveBeenCalled()
        expect(pool['idleTimers'].size).toBe(idleTimers)
        expect(scriptedRelays()[0]?.child).toBe(a.child)
        const scan = vi.spyOn(processScan, 'scanCodexLeaseProcesses').mockResolvedValue({
          bounded: true,
          unreadable: [],
          tagged: (id) => (id === oldWorkload ? [4242] : [])
        })
        const prepare = vi.spyOn(pool, 'preparePlacedRun')
        const sent = rig.send('Continue', undefined, { fence: record().lease.runtimeFence })
        expect(await sent.result).toMatchObject({ ok: true })
        await eventually(async () =>
          expect(await rig.submission(sent.id)).toMatchObject({ dispatchState: 'rejected' })
        )
        const queued = prepare.mock.calls.findIndex(([, , start]) => start.startedFor === sent.id)
        await expect(prepare.mock.results[queued]?.value).rejects.toBeInstanceOf(
          CodexKeptWorkActiveError
        )
        await eventually(() => expect(child()?.phase).toBe('ready'))
        expect(codexPooledRunOf(SESSION)).toEqual(old)
        expect(a.requests).not.toContain('turn/start')
        scan.mockResolvedValue({ bounded: true, unreadable: [], tagged: () => [] })
        expect(await adapter.closeSession(SESSION)).toBe(true)
        return
      }
      const siblingResume = '019fd532-7c11-7a90-b6de-4e1a2c3d5f61'
      expect(
        await rig.host.attach(
          QUEUED_RIG_CALLER,
          hostTestAttachParams(null, {
            envelope: {
              sessionId: sibling,
              clientOperationId: hostTestOperationId(),
              expectedRuntimeFence: null,
              payloadFingerprint: ''
            },
            accountHome: { variable: 'CODEX_HOME', path: A },
            providerHandle: { kind: 'codex', threadId: siblingResume }
          })
        )
      ).toMatchObject({ ok: true })
      await eventually(() =>
        expect(rig.host.collaboratorsForTests().sessions.get(sibling)?.child?.phase).toBe('ready')
      )
      expect(scriptedRelays()).toHaveLength(1)
      const siblingThread = activeProviderContext(rig.store.getRecord(sibling)!).head!.handle
        .nativeId
      const siblingSend = rig.send('sibling stays on A', undefined, { sessionId: sibling })
      expect(await siblingSend.result).toMatchObject({ ok: true })
      await eventually(() =>
        expect(a.payloads).toContainEqual({
          method: 'turn/start',
          params: expect.objectContaining({
            threadId: siblingThread,
            clientUserMessageId: siblingSend.id
          })
        })
      )
      const siblingTurn = `turn-${a.requests.indexOf('turn/start') + 1}`
      const liveTurns = new Map(helpers.map((id) => [id, `turn-${id}`]))
      const parents = new Map([
        [helpers[0], thread],
        [helpers[1], helpers[0]]
      ])
      a.respond = (method, { threadId }) => {
        const id = String(threadId)
        const parent = parents.get(id)
        if (method === 'thread/loaded/list') {
          return { data: [thread, siblingThread, ...parents.keys()], nextCursor: null }
        }
        if (method === 'thread/read') {
          return {
            thread: {
              id,
              source: parent ? { subAgent: { thread_spawn: { parent_thread_id: parent } } } : null
            }
          }
        }
        if (method === 'thread/turns/list') {
          return {
            data: liveTurns.has(id)
              ? [{ id: liveTurns.get(id), status: 'inProgress', items: [] }]
              : [],
            nextCursor: null
          }
        }
        if (method === 'turn/interrupt' && liveTurns.has(id)) {
          notification(a, 'turn/completed', {
            threadId,
            turn: { id: liveTurns.get(id), status: 'interrupted', items: [] }
          })
          liveTurns.delete(id)
          return {}
        }
        return undefined
      }
      for (const [id, parent] of parents) {
        notification(a, 'thread/started', {
          thread: { id, source: { subAgent: { thread_spawn: { parent_thread_id: parent } } } }
        })
        notification(a, 'turn/started', {
          threadId: id,
          turn: { id: liveTurns.get(id), status: 'inProgress', items: [] }
        })
      }
      await appendUsageLimitedTurn(rig.journal(), { fence: oldFence, resetsAt: NOW + 60_000 })
      home = B
      const oldOpens = a.payloads.filter(({ method }) => method === 'thread/resume').length
      const send = () =>
        rig.send(NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE, undefined, {
          fence: record().lease.runtimeFence,
          personsMessage: true
        })
      let sent = send()
      expect(await sent.result).toMatchObject({ ok: true })
      await eventually(() => expect(delayedWrite ? endWrites : sweeps).toBe(delayedWrite ? 1 : 2))
      expect(a.payloads.filter(({ method }) => method === 'thread/resume')).toHaveLength(oldOpens)
      await expect(readFile(rollout(B))).rejects.toHaveProperty('code', 'ENOENT')
      expect(codexPooledRunOf(SESSION)).toEqual(old)
      expect(scriptedRelays()).toHaveLength(1)
      expect(
        a.payloads
          .filter(({ method }) => method === 'turn/interrupt')
          .map(({ params }) => params?.threadId)
          .sort()
      ).toEqual([...helpers].sort())
      expect(
        a.payloads.filter(
          ({ method, params }) => method === 'turn/start' && params?.threadId === thread
        )
      ).toHaveLength(0)
      if (!delayedWrite) {
        expect(oldLease.closeResult).toEqual({ root: 'exited', tree: 'live' })
        expect(server.draining).toBe(true)
      }
      const finishSibling = async () => {
        expect(codexPooledRunOf(sibling)?.relayId).toBe(old.relayId)
        notification(a, 'turn/completed', {
          threadId: siblingThread,
          turn: { id: siblingTurn, status: 'completed', items: [] }
        })
        await eventually(async () =>
          expect(await rig.submission(siblingSend.id, sibling)).toMatchObject({
            dispatchState: 'accepted'
          })
        )
      }
      if (delayedWrite) {
        await finishSibling()
        await adapter.closeSession(sibling)
        await handBack()
        write.resolve()
      } else if (persistent) {
        await eventually(async () =>
          expect(await rig.submission(sent.id)).toMatchObject({ dispatchState: 'rejected' })
        )
        const aOptions = {
          sessionId: SESSION,
          skillRoots: [],
          start: queuedStart,
          launchAccount: { route: 'managed' as const, accountId: 'A', codexHome: A }
        }
        await expect(pool.open(launch(A), {}, aOptions)).rejects.toMatchObject({
          code: 'tree-close-unproven'
        })
        const closed = vi.spyOn(server, 'closed', 'get').mockReturnValue(true)
        const stop = vi.spyOn(server, 'stop').mockResolvedValue(false)
        await expect(
          pool.preparePlacedRun(SESSION, target, queuedStart, thread)
        ).rejects.toMatchObject({ code: 'tree-close-unproven' })
        expect(stop).not.toHaveBeenCalled()
        expect(sweeps).toBe(2)
        closed.mockRestore()
        stop.mockRestore()
        await finishSibling()
        await adapter.closeSession(sibling)
        await handBack()
        void withProviderRelayRebind(SESSION, () => rebind.promise)
        retry.resolve(true)
        parents.set('late-helper', helpers[1])
        sent = send()
        expect(await sent.result).toMatchObject({ ok: true })
      } else {
        retry.resolve(true)
      }
      await eventually(() => {
        expect(record().launchedAccount).toMatchObject({
          route: 'managed',
          accountId: 'B',
          accountHome: codexHome(B)
        })
        expect(
          scriptedRelays()[1]?.payloads.filter(({ method }) => method === 'turn/start')
        ).toEqual([
          {
            method: 'turn/start',
            params: expect.objectContaining({ threadId: thread, clientUserMessageId: sent.id })
          }
        ])
      })
      expect(await readFile(rollout(B), 'utf8')).toBe(contents)
      if (delayedWrite) {
        expect(sweeps).toBe(1)
        expect(endWrites).toBe(2)
      }
      expect(codexPooledRunOf(SESSION)?.workload).not.toBe(oldWorkload)
      expect(record().lease.runtimeFence).toBeGreaterThan(oldFence)
      if (persistent) {
        expect(a.payloads).toContainEqual({
          method: 'thread/unsubscribe',
          params: { threadId: 'late-helper' }
        })
        expect(scriptedRelays()[0]?.child).not.toBe(a.child)
      } else if (!delayedWrite) {
        await finishSibling()
      }
      await eventually(async () =>
        expect(await rig.submission(sent.id)).toMatchObject({ dispatchState: 'accepted' })
      )
    } finally {
      rebind.resolve()
      write.resolve()
      retry.resolve(true)
      await rig.dispose()
    }
  },
  15000
)

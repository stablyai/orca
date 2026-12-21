import type * as CodexRelay from '../codex-app-server-relay'
import { afterEach, expect, it, vi } from 'vitest'
import { activeProviderContext } from '../../../../shared/agent-session/conversation-context/agent-session-provider-context'
import * as hostData from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import * as rigFix from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { releaseIdleChatsOnOtherAccount } from '../../../native-chat/agent-session-wire/host/structured-agent-session-account-switch'
import { retireCodexAuthForHome } from '../../structured/launch/codex-auth-retirement'
import {
  codexHomeVar,
  disposeAccountMoveRigs,
  openAccountMoveRig
} from './codex-shared-server-account-move.test-fixture'
import { chat, fakeCodex, launch } from './codex-shared-server-pool-fixture'
import * as relayed from './codex-shared-server-relayed.test-fixture'

vi.mock('../codex-app-server-relay', async (original) => {
  const fx = await import('./codex-shared-server-relayed.test-fixture')
  return fx.withScriptedRelay(await original<typeof CodexRelay>())
})

const S = hostData.HOST_TEST_SESSION
const SIB = 'session-sibling'
const LATE_SIB = 'session-late-sibling'
const relays = () => relayed.scriptedRelays()
const emit = (r: relayed.ScriptedRelay, method: string, params: object) =>
  r.channel.emit(JSON.stringify({ jsonrpc: '2.0', method, params }))

const UNAUTHORIZED_ERROR = {
  message:
    'Your access token could not be refreshed because you have since logged out or signed in to another account. Please sign in again.',
  codexErrorInfo: 'unauthorized'
}

afterEach(async () => {
  await disposeAccountMoveRigs()
})

it.skipIf(process.platform === 'win32')(
  'recycles a pooled Codex app-server after notSignedIn on the same account, moves sibling chats off it, and ignores late failures from the superseded server',
  async () => {
    const { A, rig, child, record } = await openAccountMoveRig({
      sweep: async () => true
    })
    try {
      await rig.host.setSessionTabVisibility(S, true)
      await eventually(() => expect(child()?.phase).toBe('ready'))

      const attachSibling = async (sessionId: string, threadId: string) => {
        const envelope = { ...hostData.hostTestAttachParams(null).envelope, sessionId }
        const params = hostData.hostTestAttachParams(null, {
          envelope,
          accountHome: codexHomeVar(A),
          providerHandle: { kind: 'codex' as const, threadId }
        })
        expect(await rig.host.attach(rigFix.QUEUED_RIG_CALLER, params)).toMatchObject({ ok: true })
        await eventually(() =>
          expect([child(sessionId)?.phase, relays().length]).toEqual(['ready', 1])
        )
      }
      await attachSibling(SIB, '019fd532-7c11-7a90-b6de-4e1a2c3d5f62')
      await attachSibling(LATE_SIB, '019fd532-7c11-7a90-b6de-4e1a2c3d5f64')

      const staleRelay = relays()[0]!
      const thread = activeProviderContext(record()).head!.handle.nativeId
      const sibThread = activeProviderContext(record(SIB)).head!.handle.nativeId
      const lateThread = activeProviderContext(record(LATE_SIB)).head!.handle.nativeId

      const firstSend = rig.send('first turn')
      expect(await firstSend.result).toMatchObject({ ok: true })
      await eventually(() =>
        expect(staleRelay.payloads).toContainEqual({
          method: 'turn/start',
          params: expect.objectContaining({ threadId: thread, clientUserMessageId: firstSend.id })
        })
      )
      emit(staleRelay, 'turn/started', {
        threadId: thread,
        turn: { id: 'turn-1', status: 'inProgress', items: [] }
      })
      emit(staleRelay, 'error', {
        threadId: thread,
        turnId: 'turn-1',
        error: UNAUTHORIZED_ERROR,
        willRetry: false
      })
      emit(staleRelay, 'turn/completed', {
        threadId: thread,
        turn: { id: 'turn-1', status: 'failed', items: [], error: UNAUTHORIZED_ERROR }
      })
      await eventually(async () => {
        const facts = await rig.journal().reads.outgrownChild({ fence: child()!.fence })
        expect(facts.signedOut).toBe(true)
      })

      // Retrying on the same account spawns a fresh pooled server instead of reusing the stale one.
      const retrySend = rig.send('Continue')
      expect(await retrySend.result).toMatchObject({ ok: true })
      await eventually(() => {
        expect(relays()).toHaveLength(2)
        expect(relays()[1]!.payloads).toContainEqual({
          method: 'turn/start',
          params: expect.objectContaining({ threadId: thread, clientUserMessageId: retrySend.id })
        })
      })
      expect(
        staleRelay.payloads.filter(
          (p) => p.method === 'turn/start' && p.params?.clientUserMessageId === retrySend.id
        )
      ).toHaveLength(0)

      // A successful turn on the fresh server clears the home's signed-out latch.
      emit(relays()[1]!, 'turn/started', {
        threadId: thread,
        turn: { id: 'turn-2', status: 'inProgress', items: [] }
      })
      emit(relays()[1]!, 'turn/completed', {
        threadId: thread,
        turn: { id: 'turn-2', status: 'completed', items: [] }
      })
      await relayed.settleTurns()

      // A late unauthorized error from a sibling still on the superseded server must not retire S.
      emit(staleRelay, 'error', {
        threadId: lateThread,
        turnId: 'late-turn',
        error: UNAUTHORIZED_ERROR,
        willRetry: false
      })
      await relayed.settleTurns()
      expect(rig.host.deps.adapter.launchAuthRetired?.(S)).toBe(false)

      // The sibling chat that never saw an error still moves to the fresh server on its next send.
      expect(rig.host.deps.adapter.launchAuthRetired?.(SIB)).toBe(true)
      const sibSend = rig.send('sibling turn', undefined, { sessionId: SIB })
      expect(await sibSend.result).toMatchObject({ ok: true })
      await eventually(() =>
        expect(relays()[1]!.payloads).toContainEqual({
          method: 'turn/start',
          params: expect.objectContaining({ threadId: sibThread, clientUserMessageId: sibSend.id })
        })
      )
      expect(
        staleRelay.payloads.filter(
          (p) => p.method === 'turn/start' && p.params?.clientUserMessageId === sibSend.id
        )
      ).toHaveLength(0)
      expect(relays()).toHaveLength(2)
      expect(rig.host.deps.adapter.launchAuthRetired?.(S)).toBe(false)
      expect(rig.host.deps.adapter.launchAuthRetired?.(SIB)).toBe(false)
    } finally {
      await rig.dispose()
    }
  },
  20_000
)

it('drains a non-relayed shared server on markAuthRetired and retires idle servers by account home', async () => {
  const { servers, pool } = fakeCodex()
  const connA = await pool.open(launch('/home/a/.codex'), chat().handlers, {
    sessionId: 'a',
    skillRoots: []
  })
  const connSib = await pool.open(launch('/home/a/.codex'), chat().handlers, {
    sessionId: 'a-sib',
    skillRoots: []
  })
  const connB = await pool.open(launch('/home/b/.codex'), chat().handlers, {
    sessionId: 'b',
    skillRoots: []
  })
  expect(servers).toHaveLength(2)

  // Auth failure marks both the failing lease and its sibling auth-retired and drains the server.
  connA.markAuthRetired?.()
  expect(connA.authRetired).toBe(true)
  expect(connSib.authRetired).toBe(true)
  expect(connB.authRetired).toBe(false)

  await connA.close()
  const connA2 = await pool.open(launch('/home/a/.codex'), chat().handlers, {
    sessionId: 'a',
    skillRoots: []
  })
  expect(connA2.pid).not.toBe(servers[0]!.pid)
  expect(connA2.authRetired).toBe(false)

  // Reauthentication retires the idle server for home B without disturbing the fresh server for A.
  await connSib.close()
  await connB.close()
  pool.retireAuthForHome('/home/b/.codex')
  const connB2 = await pool.open(launch('/home/b/.codex'), chat().handlers, {
    sessionId: 'b2',
    skillRoots: []
  })
  const connA3 = await pool.open(launch('/home/a/.codex'), chat().handlers, {
    sessionId: 'a3',
    skillRoots: []
  })
  expect(connB2.pid).not.toBe(servers[1]!.pid)
  expect(connA3.pid).toBe(connA2.pid)
})

it.skipIf(process.platform === 'win32')(
  'releases idle Codex chats on the reauthenticated home while keeping chats on other homes',
  async () => {
    const { A, B, state, rig, child } = await openAccountMoveRig({
      sweep: async () => true
    })
    try {
      // Keep each session's selected home equal to its own launched home so only auth retirement evicts.
      rig.host.deps.launchAccountHome = async (rec) => rec.accountHome
      await rig.host.setSessionTabVisibility(S, true)
      await eventually(() => expect(child()?.phase).toBe('ready'))

      state.home = B
      const sibEnv = { ...hostData.hostTestAttachParams(null).envelope, sessionId: SIB }
      const sibHandle = { kind: 'codex' as const, threadId: '019fd532-7c11-7a90-b6de-4e1a2c3d5f63' }
      const sibParams = hostData.hostTestAttachParams(null, {
        envelope: sibEnv,
        accountHome: codexHomeVar(B),
        providerHandle: sibHandle
      })
      expect(await rig.host.attach(rigFix.QUEUED_RIG_CALLER, sibParams)).toMatchObject({ ok: true })
      await eventually(() => expect(child(SIB)?.phase).toBe('ready'))

      retireCodexAuthForHome(A, 'A')
      await releaseIdleChatsOnOtherAccount(rig.host, 'codex', () => true)

      expect(child(S)).toBeNull()
      expect(child(SIB)?.phase).toBe('ready')
    } finally {
      await rig.dispose()
    }
  },
  20_000
)

it.skipIf(process.platform === 'win32')(
  'preserves a running background command on a same-account retry after notSignedIn, while still retiring after switching accounts',
  async () => {
    const { A, B, state, rig, child, record } = await openAccountMoveRig({
      sweep: async () => true
    })
    try {
      await rig.host.setSessionTabVisibility(S, true)
      await eventually(() => expect(child()?.phase).toBe('ready'))

      const firstRelay = relays()[0]!
      const thread = activeProviderContext(record()).head!.handle.nativeId
      let liveTerminals: { itemId: string; processId: string }[] = [
        { itemId: 'cmd-1', processId: 'proc-1' }
      ]
      const terminatedProcessIds: string[] = []
      firstRelay.respond = (method, params) => {
        if (method === 'thread/backgroundTerminals/list') {
          return { data: liveTerminals, nextCursor: null }
        }
        if (method === 'thread/backgroundTerminals/terminate') {
          const processId = String(params.processId ?? '')
          terminatedProcessIds.push(processId)
          liveTerminals = liveTerminals.filter((t) => t.processId !== processId)
          return { terminated: true }
        }
        return undefined
      }

      // Turn 1 starts a background command that outlives the turn.
      const turn1Send = rig.send('start background command')
      expect(await turn1Send.result).toMatchObject({ ok: true })
      await eventually(() =>
        expect(firstRelay.payloads).toContainEqual({
          method: 'turn/start',
          params: expect.objectContaining({ threadId: thread, clientUserMessageId: turn1Send.id })
        })
      )
      const turn1Id = `turn-${firstRelay.requests.lastIndexOf('turn/start') + 1}`
      emit(firstRelay, 'item/started', {
        threadId: thread,
        turnId: turn1Id,
        item: {
          type: 'commandExecution',
          id: 'cmd-1',
          status: 'inProgress',
          source: 'unifiedExecStartup',
          processId: 'proc-1',
          command: 'sleep 999'
        }
      })
      emit(firstRelay, 'turn/completed', {
        threadId: thread,
        turn: { id: turn1Id, status: 'completed', items: [] }
      })
      await eventually(() => {
        expect(rig.host.collaboratorsForTests().clientDelivery.childWorkOpen(S, 'non-agent')).toBe(
          true
        )
      })

      // Turn 2 fails signed out while the background command is still running.
      const turn2Send = rig.send('second turn')
      expect(await turn2Send.result).toMatchObject({ ok: true })
      await eventually(() =>
        expect(firstRelay.payloads).toContainEqual({
          method: 'turn/start',
          params: expect.objectContaining({ threadId: thread, clientUserMessageId: turn2Send.id })
        })
      )
      const turn2Id = `turn-${firstRelay.requests.lastIndexOf('turn/start') + 1}`
      emit(firstRelay, 'error', {
        threadId: thread,
        turnId: turn2Id,
        error: UNAUTHORIZED_ERROR,
        willRetry: false
      })
      emit(firstRelay, 'turn/completed', {
        threadId: thread,
        turn: { id: turn2Id, status: 'failed', items: [], error: UNAUTHORIZED_ERROR }
      })
      await eventually(async () => {
        const facts = await rig.journal().reads.outgrownChild({ fence: child()!.fence })
        expect(facts.signedOut).toBe(true)
        expect(rig.host.deps.adapter.launchAuthRetired?.(S)).toBe(true)
      })

      // Retrying on the same account must preserve the live background command and keep the child.
      const sameAccountRetry = rig.send('retry on same account')
      expect(await sameAccountRetry.result).toMatchObject({ ok: true })
      await eventually(() =>
        expect(firstRelay.payloads).toContainEqual({
          method: 'turn/start',
          params: expect.objectContaining({
            threadId: thread,
            clientUserMessageId: sameAccountRetry.id
          })
        })
      )
      expect(relays()).toHaveLength(1)
      expect(terminatedProcessIds).toEqual([])
      expect(firstRelay.requests).not.toContain('thread/backgroundTerminals/terminate')
      expect(firstRelay.requests).not.toContain('thread/backgroundTerminals/clean')

      // Complete the same-account retry turn (again signed out) so the chat has no active turn.
      const turn3Id = `turn-${firstRelay.requests.lastIndexOf('turn/start') + 1}`
      emit(firstRelay, 'error', {
        threadId: thread,
        turnId: turn3Id,
        error: UNAUTHORIZED_ERROR,
        willRetry: false
      })
      emit(firstRelay, 'turn/completed', {
        threadId: thread,
        turn: { id: turn3Id, status: 'failed', items: [], error: UNAUTHORIZED_ERROR }
      })
      await relayed.settleTurns()

      // Switching to a different account and sending explicitly still retires past the command.
      expect(state.home).toBe(A)
      state.home = B
      const switchedAccountSend = rig.send('continue on account B')
      expect(await switchedAccountSend.result).toMatchObject({ ok: true })
      await eventually(() => {
        expect(relays()).toHaveLength(2)
        expect(relays()[1]!.payloads).toContainEqual({
          method: 'turn/start',
          params: expect.objectContaining({
            threadId: thread,
            clientUserMessageId: switchedAccountSend.id
          })
        })
      })
      expect(terminatedProcessIds).toEqual(['proc-1'])
    } finally {
      await rig.dispose()
    }
  },
  20_000
)

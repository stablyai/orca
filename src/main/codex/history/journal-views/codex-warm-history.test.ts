import { mkdir, utimes } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { refreshOpenStructuredAgentSessionAtRestHistory } from '../../../native-chat/agent-session-wire/host/structured-agent-session-at-rest-history-refresh'
import {
  collectSubscriber,
  createRestTestRig,
  readerSaw,
  REST_TEST_CALLER,
  restTestSend
} from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-rest-test-rig.test-fixture'
import {
  HOST_TEST_SESSION as SESSION,
  hostTestAttachParams
} from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { claudeAndCodexAgents } from '../../../native-chat/agent-session-wire/providers/testing/structured-agent-session-adapter-router.test-fixture'
import {
  chat,
  fakeCodex,
  launch
} from '../../app-server/shared-servers/codex-shared-server-pool-fixture'
import { CodexStructuredSessionAdapter } from '../../structured/session-lifecycle/codex-structured-session-adapter'
import * as f from './__tests__/codex-at-rest-history-fixture'

it('retires only the stale Codex lease, streams images and turns, then resumes beside a busy sibling', async () => {
  const { pool, servers } = fakeCodex('ends', 'exited', true, { startedThreadId: f.THREAD })
  const sibling = chat()
  const other = await pool.open(launch(), sibling.handlers, { sessionId: 'other', skillRoots: [] })
  const otherId = 'other-thread'
  await other.request('thread/resume', { threadId: otherId })
  const server = servers[0]!
  server.handlers.onNotification?.('turn/started', {
    threadId: otherId,
    turn: { id: 'active', status: 'inProgress' }
  })
  const codex = new CodexStructuredSessionAdapter({
    resolveLaunch: async () => ({
      ...launch(),
      prefixArgs: [],
      codexHome: rig.root,
      resumeThreadId:
        rig.store.getRecord(SESSION)?.providerHandleChain.at(-1)?.handle.nativeId ?? null
    }),
    openConnection: (_launch, handlers) =>
      pool.open(launch(), handlers ?? {}, { sessionId: SESSION, skillRoots: [] }),
    readProcessStartTime: async () => null
  })
  const confirmIdle = vi.fn(async () => 'idle' as const)
  const dispatch = vi.fn(async () => ({
    state: 'accepted' as const,
    providerIdentity: {
      provider: 'codex' as const,
      threadId: f.THREAD,
      turnId: 'turn-0',
      ordinal: 0
    }
  }))
  const rig = await createRestTestRig({
    agents: claudeAndCodexAgents(codex),
    adapter: Object.assign(codex, { confirmIdle, dispatch }),
    idleSweep: { intervalMs: 60000, idleMs: () => null }
  })
  const sub = collectSubscriber()
  try {
    const attached = await rig.host.attach(
      REST_TEST_CALLER,
      hostTestAttachParams(null, {
        accountHome: { variable: 'CODEX_HOME', path: rig.root },
        providerHandle: { kind: 'codex', threadId: f.THREAD }
      })
    )
    expect(attached.ok).toBe(true)
    await rig.store.setSessionTabVisibility(SESSION, true)
    const c = rig.host.collaboratorsForTests()
    const refresh = () =>
      refreshOpenStructuredAgentSessionAtRestHistory(
        {
          ...c,
          isStarting: (id) => c.runtimeState.startFlights.has(id),
          retireIdleChild: c.lifetime.idleSweep.retireIdleChild
        },
        SESSION
      )
    const send = async (text: string, count: number) => {
      const fence = rig.store.getConversation(SESSION)!.currentFence
      expect((await rig.host.send(REST_TEST_CALLER, restTestSend(text, fence))).ok).toBe(true)
      await vi.waitFor(() => {
        expect(dispatch).toHaveBeenCalledTimes(count)
        expect(c.runtimeState.hasDeliveryWork(SESSION)).toBe(false)
      })
    }
    await send('hello', 1)
    const session = c.sessions.get(SESSION)!
    await f.appendTopoTurn(session.journal, SESSION, 'turn-0', 'Initial prompt', 'Initial reply')
    const dir = join(rig.root, 'sessions', '2026', '12', '15')
    await mkdir(dir, { recursive: true })
    const file = join(dir, `rollout-2026-12-15T00-00-00-${f.THREAD}.jsonl`)
    const write = async (rows: typeof f.BASE, seconds: number) => {
      await f.writeRows(file, rows)
      const time = new Date(f.NOW + seconds * 1000)
      await utimes(file, time, time)
    }
    const unsub = await rig.host.subscribe({ id: 'live', sessionId: SESSION, emit: sub.emit })
    await write(f.BASE, 0)
    await refresh()
    expect(confirmIdle).not.toHaveBeenCalled()
    const image = f.itemEv(12, 'turn-img', {
      type: 'ImageGeneration',
      id: 'img',
      status: 'completed',
      saved_path: '/tmp/cat.png'
    })
    const rows = [...f.BASE, ...f.turn('turn-img', 10, 'Draw', 'Done', { extra: [image] })]
    await write(rows, 17)
    confirmIdle.mockImplementationOnce(async () => {
      await write(f.BASE, 18)
      return 'idle' as const
    })
    await refresh()
    expect(confirmIdle).toHaveBeenCalledTimes(1)
    expect(server.hasWriter(f.THREAD)).toBe(true)
    await write(rows, 19)
    await refresh()
    expect(session.child).toBeNull()
    expect(server.hasWriter(f.THREAD)).toBe(false)
    await vi.waitFor(() => expect(readerSaw(sub.events).texts).toContain('Done'))
    expect(await f.tail(session.journal)).toContainEqual(
      expect.objectContaining({
        body: expect.objectContaining({
          blocks: expect.arrayContaining([{ type: 'image-ref', path: '/tmp/cat.png' }])
        })
      })
    )
    await write([...rows, ...f.turn('next', 20, 'Again', 'Second')], 27)
    await refresh()
    expect(await f.texts(session.journal)).toContain('Second')
    expect(
      (await f.tail(session.journal)).filter(
        (i) => i.body.kind === 'status' && i.body.presentation === 'continued-outside'
      )
    ).toHaveLength(1)
    await send('follow up', 2)
    expect(server.hasWriter(f.THREAD)).toBe(true)
    expect(servers).toHaveLength(1)
    expect(
      server.requests.filter((r) => ['turn/interrupt', 'thread/unsubscribe'].includes(r.method))
    ).toEqual([{ method: 'thread/unsubscribe', params: { threadId: f.THREAD } }])
    server.handlers.onNotification?.('turn/completed', {
      threadId: otherId,
      turn: { id: 'active', status: 'completed' }
    })
    expect(sibling.notifications.at(-1)?.method).toBe('turn/completed')
    expect(sibling.exits).toEqual([])
    unsub()
  } finally {
    await codex.closeAll()
    await other.close()
    await rig.dispose()
  }
})

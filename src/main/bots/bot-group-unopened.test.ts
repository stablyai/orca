import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { BotFailureError } from '../../shared/bots/bot-failure-copy'
import { setWorkspace } from '../runtime/orchestration/db/bot-groups/bot-group-workspace'
import { openGroupExecution } from './bot-group-execution-admission'
import { room, setup } from './bot-group-recovery.test-fixture'
import { assertTurnActive, recordTurnError } from './bot-group-stopped-turn'
import { installWorkspaceHost, workspaceLaunch } from './bot-workspace-execution'
import { makeTestBot } from './bot.test-fixture'

const ports = vi.hoisted(() => ({ host: vi.fn(), create: vi.fn() }))
vi.mock('./bot-chat-session', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  requireStructuredHost: ports.host,
  startBotSession: ports.create
}))

async function fixture() {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'unopened-')))
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
  const bot = makeTestBot({ id: 'scout', folderWorkspaceId: 'scout' })
  const { groups, store, db } = setup({ bots: { enabled: () => true, list: () => [bot] } })
  const group = room(randomUUID())
  const seat = group.members[0]
  store.put(group)
  const serviceId = randomUUID()
  const authority = {
    serviceId,
    canExecute: () => true,
    canManage: () => true,
    allowWorker: () => false,
    botHome: () => ({ workspaceId: 'folder:scout', agent: 'codex' }),
    resolve: () => ({ path: dir, visible: true, local: true, isHome: false })
  }
  installWorkspaceHost(db, authority)
  await setWorkspace(
    groups,
    authority,
    group.id,
    { serviceId, kind: 'folder', id: `folder:${randomUUID()}` },
    0
  )
  function post() {
    const operationId = randomUUID()
    return store.append(
      {
        id: randomUUID(),
        groupId: group.id,
        author: { kind: 'owner' },
        text: 'local',
        createdAt: 1,
        turns: [{ ...seat, operationId, agent: 'codex', botName: 'Scout', avatar: null }]
      },
      new Map([[operationId, 'queued']])
    )
  }
  const message = post()
  const turn = message.turns[0]
  const id = turn.sessionId
  recordTurnError(
    groups,
    message.id,
    turn.operationId,
    new BotFailureError('groupWorkspaceReadOnly')
  )
  store.delivered([turn.operationId])
  const transient = { starting: false, duringStop: () => {} }
  ports.create.mockReset()
  ports.host.mockResolvedValue({
    reads: { hasLiveChild: () => false, agentStarting: () => transient.starting },
    hasChildWorkOpen: () => false,
    deps: {
      store: {
        getRecord: (s: string) =>
          s === seat.sessionId ? { lease: { runtimeFence: 1 } } : undefined,
        getConversation: () => undefined,
        isSessionUnreadable: () => false,
        deletedChats: { hasSession: () => false },
        requireWritableRecord: () => ({ lease: { runtimeFence: 1 } })
      }
    },
    cancel: async () => {
      transient.duringStop()
      return { ok: true, value: { cancelled: true } }
    },
    conversation: async () => ({ journal: { queuedMessages: { list: async () => [] } } })
  })
  const open = async () =>
    openGroupExecution(groups, id, await ports.host(), () => {
      assertTurnActive(groups, message, turn)
      return bot
    })
  const held = () =>
    !!db.db.prepare('SELECT 1 FROM bot_workspace_room_holds WHERE group_id=?').get(group.id)
  const stop = () => groups.stop(group.id)
  return { stop, held, post, open, db, id, dir, transient }
}

it('stops an unopened reservation without inventing an exit, and only allows later work', async () => {
  const { stop, open, post, id, db, dir, held } = await fixture()
  await stop()
  expect(held()).toBe(false)
  expect(
    db.db.prepare('SELECT 1 FROM bot_workspace_stop_instances WHERE session=?').get(id)
  ).toBeUndefined()
  await expect(open()).rejects.toThrow()
  const next = post()
  expect(next.turns[0].sessionId).toBe(id)
  await expect(open()).rejects.toThrow()
  expect(await workspaceLaunch(db, id, 'folder:scout', 'codex')).toBe(dir)
  await expect(stop()).rejects.toThrow(/may still write/)
  expect(held()).toBe(true)
  expect(post).toThrow()
})

it('keeps the hold when creation started but its record has not appeared', async () => {
  const { stop, open, held, post } = await fixture()
  const entered = Promise.withResolvers<void>()
  const finish = Promise.withResolvers<void>()
  ports.create.mockImplementationOnce(() => {
    entered.resolve()
    return finish.promise
  })
  const opening = open()
  await entered.promise
  try {
    await expect(stop()).rejects.toThrow(/may still write/)
    expect(held()).toBe(true)
    expect(post).toThrow()
  } finally {
    finish.resolve()
    await expect(opening).rejects.toThrow()
  }
  expect(held()).toBe(true)
})

it('does not infer a pre-migration or lost reservation from a failed turn and an empty host', async () => {
  const { stop, held, post, db, id } = await fixture()
  db.db.prepare('DELETE FROM bot_workspace_unopened WHERE session_id=?').run(id)
  await expect(stop()).rejects.toThrow(/may still write/)
  expect(held()).toBe(true)
  expect(post).toThrow()
})

it('keeps the room sealed if a start is reported during cancellation', async () => {
  const { stop, held, post, transient } = await fixture()
  transient.duringStop = () => {
    transient.starting = true
  }
  await expect(stop()).rejects.toThrow(/may still write/)
  expect(held()).toBe(true)
  expect(post).toThrow()
})

it('does not skip an outstanding delivery on the same reserved seat', async () => {
  const { stop, held, post } = await fixture()
  post()
  await expect(stop()).rejects.toThrow(/may still write/)
  expect(held()).toBe(true)
  expect(post).toThrow()
})

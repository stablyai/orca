import { simulatedExits } from './workspace-stop.test-fixture'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it, onTestFinished, vi } from 'vitest'
import { room, setup } from './bot-group-recovery.test-fixture'
import { makeTestBot } from './bot.test-fixture'
import {
  setWorkspace,
  type WorkspaceTarget
} from '../runtime/orchestration/db/bot-groups/bot-group-workspace'
import { installWorkspaceHost, workspaceExecution } from './bot-workspace-execution'
import { journalSubmission } from './bot-journal-submission.test-fixture'

const host = vi.hoisted(() => vi.fn())
vi.mock('./hosts/bot-structured-host', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  requireStructuredHost: host
}))

async function fixture() {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'lifecycle-')))
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
  const bots = ['alpha', 'beta'].map((id) => makeTestBot({ id, folderWorkspaceId: id }))
  const { db, store, groups } = setup({
    bots: { enabled: () => true, assertEnabled: () => {}, list: () => bots }
  })
  const roster = (id: string) =>
    bots.map((b) => ({ botId: b.id, sessionId: `bot-group-member-${id}-${b.id}` }))
  const id = randomUUID(),
    other = randomUUID()
  const group = { ...room(id), members: roster(id) }
  store.put(group)
  store.put({ ...room(other), members: roster(other) })
  const serviceId = randomUUID(),
    a = `folder:${randomUUID()}`,
    b = `folder:${randomUUID()}`
  const targets = new Map([
    [a, join(dir, 'a')],
    [b, join(dir, 'b')]
  ])
  for (const path of targets.values()) {
    mkdirSync(path)
  }
  let granted = true
  const authority = {
    serviceId,
    canExecute: () => granted,
    canManage: () => true,
    allowWorker: () => false,
    botHome: (botId: string) => ({ workspaceId: `folder:${botId}`, agent: 'codex' }),
    resolve: (t: WorkspaceTarget) => ({
      path: targets.get(t.id)!,
      visible: true,
      local: true,
      isHome: false
    })
  }
  installWorkspaceHost(db, authority)
  async function stage(target: string, revision: number) {
    await setWorkspace(groups, authority, id, { serviceId, kind: 'folder', id: target }, revision)
    const turns = group.members.map((m) => ({
      ...m,
      agent: 'codex' as const,
      avatar: null,
      botName: m.botId,
      operationId: randomUUID()
    }))
    return store.append(
      {
        id: randomUUID(),
        groupId: id,
        author: { kind: 'owner' },
        text: 'fixture',
        createdAt: 1,
        turns
      },
      new Map(turns.map((t) => [t.operationId, 'queued']))
    ).turns
  }
  const first = await stage(a, 0)
  const second = await stage(b, 1)
  await setWorkspace(groups, authority, id, null, 2)
  const exits = simulatedExits()
  const cancelled: string[] = [],
    returned: string[] = []
  const active = [...first, ...second]
  const modes = new Map([...active, ...group.members].map((t) => [t.sessionId, 'full-access']))
  const refused = new Set<string>()
  host.mockResolvedValue({
    serialize: exits.serialize,
    reads: {
      workspaceStopChild: exits.child,
      hasLiveChild: () => false,
      agentStarting: () => false
    },
    hasChildWorkOpen: () => false,
    mutations: {
      setOption: async (
        _caller: unknown,
        { envelope, value }: { envelope: { sessionId: string }; value: string }
      ) => {
        modes.set(envelope.sessionId, value)
        return { ok: true }
      }
    },
    deps: {
      store: {
        getConversation: (s: string) => modes.has(s),
        deletedChats: { hasSession: () => false },
        isSessionUnreadable: () => false,
        getRecord: (s: string) =>
          modes.has(s)
            ? { provider: 'codex', permissionMode: modes.get(s), lease: { runtimeFence: 1 } }
            : undefined,
        requireWritableRecord: () => ({ lease: { runtimeFence: 1 } })
      }
    },
    journalReads: () => ({
      acceptedSendOfRow: async () => journalSubmission({ clientMessageId: first[0].operationId })
    }),
    cancel: async (
      _caller: unknown,
      { envelope }: { envelope: { sessionId: string; clientOperationId: string } }
    ) => {
      cancelled.push(envelope.sessionId)
      if (refused.has(envelope.sessionId)) {
        return { ok: false }
      }
      exits.observe(envelope.sessionId, envelope.clientOperationId)
      return { ok: true, value: { cancelled: true } }
    },
    conversation: async (s: string) => ({
      journal: {
        queuedMessages: {
          list: async () =>
            active
              .filter((t) => t.sessionId === s)
              .map((t) => ({
                state: returned.includes(t.operationId) ? 'returned' : 'waiting',
                body: {},
                messageId: t.operationId
              })),
          returnStopped: async (ids: string[]) => returned.push(...ids),
          withdraw: async () => {}
        }
      }
    })
  })
  return {
    modes,
    authority,
    a,
    refused,
    db,
    id,
    other,
    groups,
    store,
    first,
    second,
    cancelled,
    returned,
    group,
    roster,
    revoke: () => {
      granted = false
    }
  }
}

import { approvalSeat } from '../runtime/orchestration/db/bot-groups/bot-group-workspace-stops'
it.each([false, true])(
  'revokes both old generations before cancelling, refusal=%s',
  async (deny) => {
    const { groups, authority, db, first, second, a, id, group, cancelled, refused } =
      await fixture()
    const old = first[0].sessionId
    const verify = () => workspaceExecution(db, old)
    expect(verify().route.target.id).toBe(a)
    expect(cancelled).toEqual([])
    if (deny) {
      refused.add(old)
    }
    const current = await import('./workspace-seat-restriction')
    const pending = setWorkspace(
      groups,
      authority,
      id,
      { serviceId: authority.serviceId, kind: 'folder', id: a },
      3,
      [group.members[0].sessionId],
      async (ticket) => {
        expect(verify).toThrow()
        expect(approvalSeat(db, old, id, undefined, 'alpha')).toBeUndefined()
        await current.finishSeatRestriction(groups, id, ticket)
      }
    )
    await (deny
      ? expect(pending).rejects.toThrow()
      : expect(pending).resolves.toMatchObject({ revision: 4 }))
    expect(verify).toThrow()
    expect(new Set(cancelled)).toEqual(new Set([old, second[0].sessionId]))
    expect(approvalSeat(db, old, id, undefined, 'alpha')).toBeUndefined()
    expect(() => groups.assertQueuedMessageAllowed(old, first[0].operationId)).toThrow()
    expect(workspaceExecution(db, first[1].sessionId).route.target.id).toBe(a)
    expect(() => groups.assertQueuedMessageAllowed('direct', 'private')).not.toThrow()
    expect(
      db.db.prepare('SELECT count(*) AS n FROM bot_workspace_restrictions WHERE pending=1').get()?.n
    ).toBe(deny ? 1 : 0)
  }
)

it('lists a retained worker after completion of the parent and drops a replaced seat', async () => {
  const { db, first, groups, group, store, id } = await fixture()
  const { workspaceActivity } = await import('./bot-group-workspace-activity')
  const turn = first[0]
  const msg = store.operationMessage(turn.operationId)!
  store.update({ ...msg, turns: msg.turns.map((t) => ({ ...t, reply: 'done' })) })
  const worker = `bot-workspace-worker-${randomUUID()}`
  const dispatch = randomUUID()
  db.bindBotGroupWorker(dispatch, turn.operationId)
  db.db
    .prepare('INSERT INTO bot_group_workspace_workers VALUES(?,?,?)')
    .run(worker, turn.sessionId, dispatch)
  const grand = `bot-workspace-worker-${randomUUID()}`
  const sub = randomUUID()
  db.bindBotGroupWorker(sub, turn.operationId)
  db.db.prepare('INSERT INTO bot_group_workspace_workers VALUES(?,?,?)').run(grand, worker, sub)
  const rows = () =>
    workspaceActivity(groups, id)
      .messages.flatMap((m) => m.turns)
      .map((t) => t.sessionId)
  expect(rows()).toContain(worker)
  expect(rows()).toContain(grand)
  store.put({
    ...group,
    members: [{ ...group.members[0], sessionId: randomUUID() }, group.members[1]]
  })
  expect(rows()).not.toContain(worker)
  expect(rows()).not.toContain(grand)
})

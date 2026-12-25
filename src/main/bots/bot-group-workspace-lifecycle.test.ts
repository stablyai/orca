import { simulatedExits } from './workspace-stop.test-fixture'
import { syncBotHomePermission } from './bot-home-permission-sync'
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
import { installWorkspaceHost } from './bot-workspace-execution'
import { readBotGroupPermissionSessions } from './bot-group-permission-sessions'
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

it('stops in-flight executions and returns queued cards across generations, only for the named group member', async () => {
  const { groups, id, first, second, group, cancelled, returned } = await fixture()
  await groups.stop(id, 'alpha')
  expect(new Set(cancelled)).toEqual(
    new Set([group.members[0].sessionId, first[0].sessionId, second[0].sessionId])
  )
  expect(new Set(returned)).toEqual(new Set([first[0].operationId, second[0].operationId]))
  expect(() =>
    groups.assertQueuedMessageAllowed(first[0].sessionId, first[0].operationId)
  ).toThrow()
  expect(() =>
    groups.assertQueuedMessageAllowed(first[1].sessionId, first[1].operationId)
  ).not.toThrow()
  expect(() => groups.assertQueuedMessageAllowed('direct', 'private')).not.toThrow()
})

it('includes active executions from both prior bindings for permission sync and blocks revoked queued work', async () => {
  const { groups, first, second, other, roster, group, revoke } = await fixture()
  const permissions = readBotGroupPermissionSessions(groups.runtime)
  expect(new Set(permissions.byBotId.get('alpha'))).toEqual(
    new Set([
      group.members[0].sessionId,
      roster(other)[0].sessionId,
      first[0].sessionId,
      second[0].sessionId
    ])
  )
  revoke()
  expect(() =>
    groups.assertQueuedMessageAllowed(first[0].sessionId, first[0].operationId)
  ).toThrow()
  expect(() =>
    groups.assertQueuedMessageAllowed(second[0].sessionId, second[0].operationId)
  ).toThrow()
})

it('explicit handoff stays in the original generation after rebind and clear, and rechecks both ends', async () => {
  const { groups, first, revoke } = await fixture()
  const scope = await groups.peerScope(first[0].sessionId, 'beta', { rootItemId: 'original' })
  expect(scope?.target.sessionId).toBe(first[1].sessionId)
  groups.assertPeerScope(scope)
  expect(await groups.peerScope('direct', 'beta', { rootItemId: 'direct' })).toBeNull()
  revoke()
  expect(() => groups.assertPeerScope(scope)).toThrow()
})

it('rejects an execution pointing to another authorized directory despite its frozen root', async () => {
  const { db, groups, first, second } = await fixture()
  db.db
    .prepare(
      'UPDATE bot_group_workspace_sessions SET target=(SELECT target FROM bot_group_workspace_sessions WHERE session_id=?) WHERE session_id=?'
    )
    .run(second[0].sessionId, first[0].sessionId)
  expect(() =>
    groups.assertQueuedMessageAllowed(first[0].sessionId, first[0].operationId)
  ).toThrow()
})
it('cannot borrow an old root after rejoining under another seat', async () => {
  const { store, group, first } = await fixture()
  const root = store.operationMessage(first[0].operationId)!
  const member = { ...group.members[0], sessionId: `bot-group-member-${randomUUID()}` }
  store.put({ ...group, members: [member, group.members[1]] })
  expect(() =>
    store.append({
      ...root,
      id: randomUUID(),
      rootRequestId: root.id,
      turns: [{ ...first[0], sessionId: member.sessionId, operationId: randomUUID() }]
    })
  ).toThrow()
})

it('synchronizes full access down to Ask through the real bot permission sync for both generations', async () => {
  const { groups, modes, first, second, group } = await fixture()
  await syncBotHomePermission(groups.runtime, 'alpha')
  for (const seats of [group.members, first, second]) {
    expect(modes.get(seats[0].sessionId)).toBe('ask')
    expect(modes.get(seats[1].sessionId)).toBe('full-access')
  }
})
it('does not report a successful stop when a live execution refuses cancellation', async () => {
  const { id, groups, refused, first, second, cancelled, returned } = await fixture()
  refused.add(second[0].sessionId)
  await expect(groups.stop(id, 'alpha')).rejects.toThrow()
  expect(cancelled).toContain(first[0].sessionId)
  expect(returned).toContain(first[0].operationId)
})

it('stops historical generations after a seat change without authorizing the replacement', async () => {
  const { groups, id, store, first, second, group, cancelled, modes } = await fixture()
  const fresh = `bot-group-member-${randomUUID()}`
  modes.set(fresh, 'full-access')
  store.put({
    ...group,
    revision: 2,
    members: [{ ...group.members[0], sessionId: fresh }, group.members[1]]
  })
  await groups.stop(id, 'alpha')
  expect(new Set(cancelled)).toEqual(new Set([fresh, first[0].sessionId, second[0].sessionId]))
  expect(store.memberOf(first[0].sessionId)).toBeNull()
})
it('keeps repeated dispatch idempotent and rejects a different operation', async () => {
  const { db, first, second } = await fixture()
  const id = randomUUID()
  db.bindBotGroupWorker(id, first[0].operationId)
  db.bindBotGroupWorker(id, first[0].operationId)
  expect(() => db.bindBotGroupWorker(id, second[0].operationId)).toThrow()
})
it('includes grandchildren and keeps separate evidence for new launches on a ticket', async () => {
  const { db, first } = await fixture()
  const { childSessions, trackInstance } = await import('./workspace-stop-inventory')
  const seat = first[0].sessionId
  const add = db.db.prepare('INSERT INTO bot_group_workspace_workers VALUES(?,?,?)')
  add.run('child', seat, randomUUID())
  add.run('grandchild', 'child', randomUUID())
  expect.soft(childSessions(db, [seat])).toEqual(['child', 'grandchild'])
  trackInstance(db, 'ticket', seat, 'one', 1).bind('generation-1')
  trackInstance(db, 'ticket', seat, 'two', 2).bind('generation-2')
  expect(
    db.db
      .prepare('SELECT generation FROM bot_workspace_stop_instances ORDER BY fence')
      .all()
      .map((r) => r.generation)
  ).toEqual(['generation-1', 'generation-2'])
})

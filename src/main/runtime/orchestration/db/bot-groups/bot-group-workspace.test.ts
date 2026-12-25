import { WORKSPACE_WORKER } from '../../../../../shared/bots/bot-group'
import { botsRootFolder } from '../../../../bots/bot-home'
import {
  mkdirSync,
  writeFileSync,
  readFileSync,
  renameSync,
  existsSync,
  realpathSync,
  mkdtempSync,
  rmSync
} from 'node:fs'
import { spawnSync } from 'node:child_process'
import { setWorkspace, readWorkspace, type WorkspaceTarget } from './bot-group-workspace'
import {
  groupLaunchDirectory,
  bindGroupWorker,
  verifyRetainedGroupWorker,
  installWorkspaceHost,
  workspaceLaunch,
  workspaceWorker
} from '../../../../bots/bot-workspace-execution'
import { resolveAgentSessionLaunchDirectory } from '../../../agent-session/launch/agent-session-launch-directory'
import type { AgentSessionRecord } from '../../../../../shared/agent-session/lifecycle/agent-session-record'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it, onTestFinished } from 'vitest'
import Database from '../../../../sqlite/sync-database'
import { BotGroupStore } from '../../../../bots/bot-group-store'

it('keeps an explicit unbound snapshot with the message and its member session', () => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'room-')))
  const db = new Database(join(dir, 'groups.db'))
  onTestFinished(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const store = new BotGroupStore(db)
  const id = randomUUID()
  store.put({
    id,
    name: 'Lilac',
    hostId: 'local',
    revision: 1,
    createdAt: 1,
    folder: 'group-lilac',
    folderWorkspaceId: 'home',
    replyMode: { kind: 'all' },
    members: [{ botId: 'orchid', sessionId: 'bot-group-member-a' }]
  })
  store.append({
    id: 'root',
    groupId: id,
    author: { kind: 'owner' },
    text: 'Check',
    createdAt: 2,
    turns: [
      {
        operationId: 'first',
        botId: 'orchid',
        sessionId: 'bot-group-member-a',
        agent: 'codex',
        avatar: null,
        botName: 'Orchid'
      }
    ]
  })
  expect(
    db
      .prepare(
        'SELECT revision, target, root_id, members FROM bot_group_workspace_posts WHERE message_id=?'
      )
      .get('root')
  ).toMatchObject({
    revision: 0,
    target: null,
    root_id: 'root',
    members: JSON.stringify([['orchid', 'bot-group-member-a']])
  })
})

it('keeps the original scope through races, handoffs, restart and clear and rechecks access', async () => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'group-')))
  const filename = join(dir, 'store.sqlite')
  let db = new Database(filename)
  const peer = new Database(filename)
  onTestFinished(() => {
    db.close()
    peer.close()
    rmSync(dir, { recursive: true, force: true })
  })
  let store = new BotGroupStore(db)
  const groupId = randomUUID(),
    other = randomUUID()
  const seat = `bot-group-member-${randomUUID()}`
  const thread = 'thread-1'
  const group = {
    id: groupId,
    name: 'Lilac',
    hostId: 'local' as const,
    revision: 1,
    createdAt: 1,
    folder: 'group-lilac',
    folderWorkspaceId: 'home',
    replyMode: { kind: 'all' as const },
    members: [{ botId: 'orchid', sessionId: seat }],
    threads: [
      { id: thread, createdAt: 1, members: [{ botId: 'orchid', sessionId: `${seat}-thread` }] }
    ]
  }
  store.put(group)
  store.put({
    ...group,
    id: other,
    name: 'Amber',
    folderWorkspaceId: 'other',
    members: [{ botId: 'orchid', sessionId: `${seat}-other` }],
    threads: []
  })
  const serviceId = randomUUID()
  const dirs = ['West', 'East', 'Home'].map((name) => join(dir, name))
  const subjects = dirs.map((path) => {
    mkdirSync(path)
    const nonce = randomUUID()
    writeFileSync(join(path, 'input.txt'), nonce)
    return nonce
  })
  const a: WorkspaceTarget = { serviceId, kind: 'folder', id: `folder:${randomUUID()}` }
  const b: WorkspaceTarget = {
    serviceId,
    kind: 'folder-project',
    id: `demo::${dirs[1]}::workspace:${randomUUID()}`
  }
  let allowed = true
  const host = {
    serviceId,
    canManage: () => true,
    canExecute: () => allowed,
    resolve: (t: WorkspaceTarget) => ({
      path: t.id === a.id ? dirs[0] : dirs[1],
      local: true,
      visible: true,
      isHome: false
    }),
    botHome: () => ({ workspaceId: 'folder:orchid', agent: 'codex' }),
    allowWorker: () => allowed
  }
  const groups = { db: { db }, queues: new Map<string, Promise<void>>() }
  installWorkspaceHost(groups.db, host)
  const save = (target: WorkspaceTarget | null, n: number) =>
    setWorkspace(groups, host, groupId, target, n)
  const post = (id: string, rootRequestId?: string, threadId?: string, room = groupId) => {
    const sessionId = room === other ? `${seat}-other` : threadId ? `${seat}-thread` : seat
    return store.append(
      {
        id,
        groupId: room,
        threadId,
        rootRequestId,
        author: { kind: 'owner' },
        text: 'input.txt',
        createdAt: 2,
        turns: [
          {
            operationId: `op-${id}`,
            botId: 'orchid',
            sessionId,
            agent: 'codex',
            avatar: null,
            botName: 'Orchid'
          }
        ]
      },
      new Map([[`op-${id}`, 'queued']])
    ).turns[0].sessionId
  }
  await expect(
    setWorkspace(groups, { ...host, canManage: () => false }, groupId, a, 0)
  ).rejects.toThrow('permission')
  await expect(save({ ...a, serviceId: 'another' }, 0)).rejects.toThrow('device')
  await Promise.all([
    save(a, 0),
    expect(
      setWorkspace({ db: { db: peer }, queues: new Map() }, host, groupId, b, 0)
    ).rejects.toThrow('conflict')
  ])
  const first = post('first')
  expect(first).not.toBe(seat)
  expect(post('same')).toBe(first)
  expect(post('topic', undefined, thread)).not.toBe(first)
  expect(post('other', undefined, undefined, other)).toBe(`${seat}-other`)
  expect(() => post('wrong', 'first', undefined, other)).toThrow('another room')
  expect(store.message('wrong')).toBeNull()
  await save(b, 1)
  const second = post('second')
  expect(second).not.toBe(first)
  await save(null, 2)
  expect(readWorkspace(groups.db, groupId)).toMatchObject({ revision: 3, target: null })
  await expect(save(a, 1)).rejects.toThrow('conflict')
  expect(post('cleared')).toBe(seat)
  expect(post('handoff', 'first')).toBe(first)
  expect(() => post('first')).toThrow()
  db.close()
  db = new Database(filename)
  groups.db = { db }
  store = new BotGroupStore(db)
  const launch = (id: string) => workspaceLaunch(groups.db, id, 'folder:orchid', 'codex')
  await expect(launch(first)).rejects.toThrow('No host')
  installWorkspaceHost(groups.db, host)
  expect(store.memberOf(first)?.group.id).toBe(groupId)
  expect(store.get(groupId).folderWorkspaceId).toBe('home')
  expect(workspaceWorker(groups.db, first, 'codex')).toBe(`id:${a.id}`)
  expect(workspaceWorker(groups.db, second, 'codex')).toBe(`id:${b.id}`)
  expect(workspaceWorker(groups.db, seat, 'codex')).toBeUndefined()
  await expect(workspaceLaunch(groups.db, first, 'folder:another', 'codex')).rejects.toThrow(
    'original bot'
  )
  const intent = (sessionId: string, callerKey = 'bot:orchid') =>
    groupLaunchDirectory(
      () => groups.db,
      {
        envelope: { sessionId, clientOperationId: 'op' },
        callerKey,
        agent: 'codex',
        worktree: 'id:folder:orchid'
      },
      'orchid',
      join(botsRootFolder(), 'orchid')
    )
  await expect(intent(first, 'bot:other')).rejects.toThrow('original bot')
  expect(await intent(seat)).toBeUndefined()
  expect(await intent(first)).toBe(dirs[0])
  expect(await intent(second)).toBe(dirs[1])
  store.bindWorker('dispatch', 'op-first')
  const worker = WORKSPACE_WORKER + randomUUID()
  expect(() => bindGroupWorker(groups.db, first, worker, 'dispatch', b.id, 'codex')).toThrow()
  bindGroupWorker(groups.db, first, worker, 'dispatch', a.id, 'codex')
  const childDirectory = () =>
    groupLaunchDirectory(
      () => groups.db,
      {
        envelope: { sessionId: worker, clientOperationId: 'op' },
        agent: 'codex',
        worktree: `id:${a.id}`,
        callerKey: 'trusted-local:orchestration:dispatch'
      },
      undefined,
      undefined
    )
  expect(await childDirectory()).toBe(dirs[0])
  store.bindWorker('nested', 'op-first')
  const nested = WORKSPACE_WORKER + randomUUID()
  bindGroupWorker(groups.db, worker, nested, 'nested', a.id, 'codex')
  expect(await workspaceLaunch(groups.db, nested, a.id, 'codex')).toBe(dirs[0])
  verifyRetainedGroupWorker(groups.db, first, worker, 'op-first', 'dispatch', 'dispatch')
  expect(() =>
    verifyRetainedGroupWorker(groups.db, second, worker, 'op-first', 'dispatch', 'dispatch')
  ).toThrow()
  expect(() =>
    verifyRetainedGroupWorker(groups.db, first, worker, 'wrong', 'dispatch', 'dispatch')
  ).toThrow()
  await expect(workspaceLaunch(groups.db, worker, b.id, 'codex')).rejects.toThrow()
  for (const [index, sessionId] of [first, second, seat].entries()) {
    const launchDirectory = (await intent(sessionId)) ?? dirs[2]
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a pinned record uses only launchDirectory.
    const cwd = await resolveAgentSessionLaunchDirectory(
      {
        store: {
          pinLaunchDirectory: async () => {
            throw new Error('unexpected pin')
          }
        },
        resolveWorkspacePath: async () => {
          throw new Error('unexpected fallback')
        }
      },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
      {
        launchDirectory,
        location: {
          workspaceId: 'folder:bot',
          executionHostId: 'local',
          wslDistro: null,
          workspaceKind: 'folder'
        }
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture passes minimal pinned launch record.
      } as AgentSessionRecord
    )
    const child = spawnSync(
      process.execPath,
      [
        '-e',
        `const fs=require('node:fs');const value=fs.readFileSync(process.argv[1],'utf8');fs.writeFileSync('result.txt',value,{flag:'wx'});console.log(JSON.stringify({cwd:process.cwd(),value}))`,
        'input.txt'
      ],
      { cwd, encoding: 'utf8', env: {} }
    )
    expect(child.status).toBe(0)
    const result = JSON.parse(child.stdout)
    expect(result).toEqual({ cwd: dirs[index], value: subjects[index] })
    expect(readFileSync(join(dirs[index], 'result.txt'), 'utf8')).toBe(subjects[index])
    const message = store.operationMessage(`op-${['first', 'second', 'cleared'][index]}`)
    if (!message) {
      throw new Error('Missing original group post')
    }
    expect(message.groupId).toBe(groupId)
    expect(message.turns[0].sessionId).toBe(sessionId)
    console.log('Directory probe only', child.pid, result)
  }
  allowed = false
  await expect(childDirectory()).rejects.toThrow()
  await expect(intent(first)).rejects.toThrow('authorized')
  await expect(launch(first)).rejects.toThrow('authorized')
  expect(() => workspaceWorker(groups.db, first, 'codex')).toThrow('authorized')
  // Binding stores a reference only. No recipient may run until confirmed.
  await expect(save(a, 3)).resolves.toMatchObject({ revision: 4 })
  const blocked = post('blocked')
  await expect(launch(blocked)).rejects.toThrow('authorized')
  allowed = true
  renameSync(dirs[0], `${dirs[0]}-removed`)
  mkdirSync(dirs[0])
  await expect(launch(first)).rejects.toThrow('mounted')
  expect(existsSync(join(dirs[0], 'result.txt'))).toBe(false)
  store.deleteGroup(groupId)
  expect(store.memberOf(second)).toBeNull()
  await expect(launch(second)).rejects.toThrow('No active')
  expect(readFileSync(join(dirs[1], 'result.txt'), 'utf8')).toBe(subjects[1])
  expect(store.get(other).name).toBe('Amber')
})

import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
  realpathSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { saveGroupWorkspace } from './bot-group-workspace-host'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import { journalSubmission, groupTurnSnapshot } from './bot-journal-submission.test-fixture'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { StructuredAgentSessionCreateIntentInput } from '../runtime/agent-session/ownership/structured-agent-session-create-adoption'
import { groupLaunchDirectory } from './bot-workspace-execution'
import { runtimeBotGroups } from './bot-group-runtime'
import { noteBotGroupMemberReply } from './bot-group-latest'
import { makeTestBot } from './bot.test-fixture'
import { botHomeFolder, botsRootFolder } from './bot-home'

const ports = vi.hoisted(() => ({ create: vi.fn(), host: vi.fn() }))
vi.mock('../runtime/rpc/methods/structured-agent-session-create-background', () => ({
  createBackgroundStructuredAgentSession: ports.create
}))
vi.mock('./hosts/bot-structured-host', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  requireStructuredHost: ports.host
}))

// Spawns 22 real Node child probes across 3 groups and 6 roles to verify workspace isolation end to end.
it('routes and settles eighteen interleaved group turns with a fixture session host', async () => {
  expect(process.versions.node.split('.')[0]).toBe('24')
  expect(process.versions.electron).toBeUndefined()
  expect(process.versions.bun).toBeUndefined()
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'group-delivery-')))
  const db = new OrchestrationDb(':memory:')
  onTestFinished(() => {
    setStructuredAgentSessionHost(null)
    db.close()
    rmSync(root, { recursive: true, force: true })
  })
  const bots = Array.from({ length: 6 }, (_, index) =>
    makeTestBot({
      id: `role-${index + 1}`,
      name: `Role${index + 1}`,
      folder: `role-${index + 1}`,
      folderWorkspaceId: randomUUID()
    })
  )
  const executions = new Map<
    string,
    {
      cwd: string
      filename: string
      value: string
      token: string
      node: string
      pid: number
    }
  >()
  const events: string[][] = []
  const serviceId = randomUUID()
  const sessions = new Map<string, string>()
  const folders = new Map<string, string>()
  const seats = new Map<string, (typeof bots)[number]>()
  const readOnly = new Set<string>()
  const journal = new Map<string, ReturnType<typeof groupTurnSnapshot>>()
  let changed = () => {}
  const runtime = {
    lookAround: {
      botOfLook: (id: string) => (readOnly.has(id) ? 'read-only' : null),
      botOfTidyUp: () => null
    },
    readStoreInstallationId: async () => serviceId,
    readMachineName: () => 'Independent fixture',
    showManagedTerminalWorkspace: async (selector: string) => ({
      id: selector.slice(3),
      path: folders.get(selector.slice(3)),
      hostId: 'local'
    }),
    getExistingOrchestrationDbForReceipts: () => db,
    getOrchestrationDb: () => db,
    notifyBotGroupsChanged: (ids?: string[]) => {
      events.push(ids ?? [])
      changed()
    },
    requireStore: () => ({
      getSettings: () => ({}),
      getRepos: () => [],
      getAllWorktreeMetaForHost: () => ({}),
      getFolderWorkspaces: () =>
        [...folders].map(([id, folderPath]) => ({
          id: id.slice(7),
          name: 'SameName',
          folderPath,
          isArchived: false
        }))
    }),
    bots: { enabled: () => true, assertEnabled: () => {}, list: () => bots }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fixture supplies only local group ports, no desktop or provider.
  const groups = runtimeBotGroups(runtime as unknown as OrcaRuntimeService)
  ports.create.mockImplementation(
    async (
      args: StructuredAgentSessionCreateIntentInput & {
        caller: { callerKey: string }
        options: { permissionMode: string }
      }
    ) => {
      const bot = bots.find((item) => args.worktree === `id:folder:${item.folderWorkspaceId}`)
      if (!bot) {
        throw new Error('Unexpected identity workspace')
      }
      expect(args.worktree).toBe(`id:folder:${bot.folderWorkspaceId}`)
      expect(args.options.permissionMode).toBe('ask')
      const path = await groupLaunchDirectory(
        () => db,
        { ...args, callerKey: args.caller.callerKey },
        bot.folderWorkspaceId,
        botHomeFolder(bot)
      )
      if (!path) {
        throw new Error('Missing group launch directory')
      }
      sessions.set(args.envelope.sessionId, path)
      return { ok: true }
    }
  )
  type Request = {
    envelope: { sessionId: string; clientOperationId: string }
    body: { blocks: { text: string }[] }
    beforeRun: () => void
    admitting: () => void
  }
  const fixtureHost = {
    reads: { hasLiveChild: () => false, childLaunchPermissionMode: (_id: string) => undefined },
    deps: {
      adapter: {},
      store: {
        deletedChats: { hasSession: () => false },
        isSessionUnreadable: () => false,
        getRecord: (id: string) => {
          const bot =
            seats.get(id) ??
            bots.find((item) => item.id === db.getWorkspaceSession(id)?.botId && sessions.has(id))
          return (
            bot && {
              provider: bot.agent,
              permissionMode: 'ask',
              location: { workspaceId: `folder:${bot.folderWorkspaceId}`, executionHostId: 'local' }
            }
          )
        },
        getConversation: (id: string) => sessions.get(id),
        requireWritableRecord: () => ({ lease: { runtimeFence: 1 } })
      }
    },
    journalReads: (id: string) => ({
      acceptedSendOfRow: async (operation: string) =>
        journalSubmission({ clientMessageId: operation }),
      operationSent: async (operation: string) =>
        journal.get(id)?.submissions.some((sub) => sub.clientMessageId === operation) ?? false,
      operationWindow: async () => ({ snapshot: journal.get(id) })
    }),
    send: async (_caller: unknown, request: Request) => {
      request.beforeRun()
      request.admitting()
      const { sessionId, clientOperationId } = request.envelope
      const cwd = sessions.get(sessionId)
      const filename = request.body.blocks[0].text.trim().split('\n').at(-1)
      if (!cwd || filename !== 'challenge.txt') {
        throw new Error('Expected only a relative filename')
      }
      expect(executions.has(clientOperationId)).toBe(false)
      expect(clientOperationId).toMatch(/^[a-zA-Z0-9_-]+$/)
      const child = spawnSync(
        process.execPath,
        [
          '-e',
          `
        const fs = require('node:fs');
        const value = fs.readFileSync(process.argv[1], 'utf8');
        const token = require('node:crypto').randomUUID();
        const filename = 'result-' + process.argv[2] + '.json';
        const evidence = { cwd: process.cwd(), filename, value, token, node: process.version, pid: process.pid };
        fs.writeFileSync(filename, JSON.stringify(evidence), { flag: 'wx' });
        console.log(JSON.stringify(evidence));
      `,
          filename,
          clientOperationId
        ],
        { cwd, encoding: 'utf8', env: {}, timeout: 5000 }
      )
      expect(child.status, child.stderr).toBe(0)
      const evidence = JSON.parse(child.stdout)
      expect(evidence.pid).toBe(child.pid)
      executions.set(clientOperationId, evidence)
      journal.set(
        sessionId,
        groupTurnSnapshot(clientOperationId, 'success', {
          kind: 'message',
          role: 'assistant',
          blocks: [{ type: 'text', text: child.stdout.trim() }]
        })
      )
      await noteBotGroupMemberReply(groups.runtime, sessionId, clientOperationId)
      return { ok: true, value: { clientMessageId: clientOperationId } }
    }
  }
  ports.host.mockResolvedValue(fixtureHost)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
  setStructuredAgentSessionHost(fixtureHost as unknown as StructuredAgentSessionHost)

  const lab = ['Alpha', 'Beta', 'Gamma'].map((name) => ({
    name,
    groupId: randomUUID(),
    id: `folder:${randomUUID()}`,
    path: join(root, name, 'SameName'),
    value: randomUUID()
  }))
  for (const room of lab) {
    folders.set(room.id, room.path)
    mkdirSync(room.path, { recursive: true })
    writeFileSync(join(room.path, 'challenge.txt'), room.value, { flag: 'wx' })
    const members = bots.map((bot) => {
      const sessionId = `bot-group-member-${randomUUID()}`
      seats.set(sessionId, bot)
      return { botId: bot.id, sessionId }
    })
    groups.store.put({
      id: room.groupId,
      name: room.name,
      folder: `group-${room.name}`,
      hostId: 'local',
      revision: 1,
      createdAt: 1,
      folderWorkspaceId: randomUUID(),
      members,
      replyMode: { kind: 'mentions' }
    })
    expect(
      await saveGroupWorkspace(groups, {
        groupId: room.groupId,
        expected: 0,
        target: { id: room.id, hostId: serviceId }
      })
    ).toEqual({ revision: 1 })
  }

  for (const [round] of bots.entries()) {
    for (const [index, room] of lab.entries()) {
      const bot = bots[(round + index) % bots.length]
      const messageId = randomUUID()
      const eventStart = events.length
      const done = Promise.withResolvers<void>()
      changed = () => {
        const turn = groups.store.message(messageId)?.turns[0]
        if (turn && groups.store.pendingContext(turn.operationId) === null) {
          done.resolve()
        }
      }
      const sent = await groups.send({
        groupId: room.groupId,
        messageId,
        revision: 1,
        text: `@${bot.name}\nchallenge.txt`,
        followUps: 'queue'
      })
      expect(sent.turns.map((turn) => turn.botId)).toEqual([bot.id])
      await done.promise
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(groups.deliveries.size).toBe(0)
      const turn = sent.turns[0]
      const job = executions.get(turn.operationId)
      expect(job).toBeDefined()
      if (!job) {
        throw new Error('No child evidence')
      }
      expect(job.cwd).toBe(room.path)
      expect(job.value).toBe(room.value)
      expect(job.node).toBe(process.version)
      expect(job.token).toMatch(/^[a-f0-9-]{36}$/)
      expect(groups.store.memberOf(turn.sessionId)?.group.id).toBe(room.groupId)
      const stored = groups.store.message(messageId)
      expect(stored?.turns[0].error).toBeUndefined()
      expect(stored?.turns[0].reply).toBe(JSON.stringify(job))
      expect(
        events
          .slice(eventStart)
          .filter((ids) => ids.length > 0)
          .flat()
      ).not.toContain(lab[(index + 1) % lab.length].groupId)
      expect(
        events
          .slice(eventStart)
          .filter((ids) => ids.length > 0)
          .flat()
      ).not.toContain(lab[(index + 2) % lab.length].groupId)
      expect(events.slice(eventStart).flat()).toContain(room.groupId)
      expect(JSON.parse(readFileSync(join(room.path, job.filename), 'utf8'))).toEqual(job)
      console.log(
        JSON.stringify({
          group: room.name,
          bot: bot.id,
          groupId: room.groupId,
          messageId,
          operationId: turn.operationId,
          sessionId: turn.sessionId,
          events: events.slice(eventStart),
          ...job
        })
      )
    }
  }
  expect(executions.size).toBe(18)
  expect(new Set([...executions.values()].map((probe) => probe.token)).size).toBe(18)
  expect(ports.create).toHaveBeenCalledTimes(18)
  const outputs = [...executions.values()]
  for (const room of lab) {
    const expected = outputs.filter((probe) => probe.cwd === room.path)
    expect(expected).toHaveLength(6)
    expect(readdirSync(room.path).sort()).toEqual(
      ['challenge.txt', ...expected.map((job) => job.filename)].sort()
    )
    expect(readFileSync(join(room.path, 'challenge.txt'), 'utf8')).toBe(room.value)
    const posts = groups.store.messages(room.groupId, 100)
    for (const job of outputs) {
      const occurrences = posts
        .flatMap((post) => post.turns)
        .filter((turn) => turn.reply === JSON.stringify(job))
      expect(occurrences).toHaveLength(job.cwd === room.path ? 1 : 0)
    }
  }
  mkdirSync(botsRootFolder(), { recursive: true })
  expect(
    readdirSync(botsRootFolder(), { recursive: true }).filter((name) =>
      String(name).includes('result-')
    )
  ).toEqual([])

  const principal = bots[0]
  const control = {
    id: `folder:${randomUUID()}`,
    groupId: randomUUID(),
    path: join(root, 'Control', 'SameName'),
    home: botHomeFolder(principal)
  }
  for (const path of [control.path, control.home]) {
    mkdirSync(path, { recursive: true })
    writeFileSync(join(path, 'challenge.txt'), randomUUID(), { flag: 'wx' })
  }
  folders.set(control.id, control.path)
  const controlMembers = bots.slice(0, 3).map((bot, index) => {
    const sessionId = `bot-group-member-${randomUUID()}`
    if (index !== 2) {
      seats.set(sessionId, bot)
    }
    if (index === 1) {
      readOnly.add(sessionId)
    }
    if (index === 0) {
      sessions.set(sessionId, control.home)
    }
    return { botId: bot.id, sessionId }
  })
  groups.store.put({
    id: control.groupId,
    name: 'Control',
    folder: 'group-Control',
    hostId: 'local',
    revision: 1,
    createdAt: 1,
    folderWorkspaceId: randomUUID(),
    members: controlMembers,
    replyMode: { kind: 'mentions' }
  })
  const post = (text: string) => ({
    groupId: control.groupId,
    messageId: randomUUID(),
    revision: 1,
    text,
    followUps: 'queue' as const
  })
  async function complete(input: ReturnType<typeof post>, size: number) {
    const done = Promise.withResolvers<void>()
    changed = () => {
      const turns = groups.store.message(input.messageId)?.turns
      if (
        turns?.length === size &&
        turns.every(
          (turn) =>
            groups.store.pendingContext(turn.operationId) === null && (turn.reply || turn.error)
        )
      ) {
        done.resolve()
      }
    }
    await groups.send(input)
    await done.promise
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(groups.deliveries.size).toBe(0)
    const receipt = groups.store.message(input.messageId)
    expect(receipt?.groupId).toBe(input.groupId)
    return receipt!.turns
  }
  function observe(label: string, turns: Awaited<ReturnType<typeof complete>>, cwd: string) {
    const job = executions.get(turns[0].operationId)
    expect(job?.cwd).toBe(realpathSync.native(cwd))
    expect(job?.value).toBe(readFileSync(join(cwd, 'challenge.txt'), 'utf8'))
    expect(turns[0].reply).toBe(JSON.stringify(job))
    expect(JSON.parse(readFileSync(join(cwd, job!.filename), 'utf8'))).toEqual(job)
    console.log(
      JSON.stringify({
        control: label,
        turns: turns.map((turn) => ({
          bot: turn.botId,
          sessionId: turn.sessionId,
          operationId: turn.operationId,
          failure: turn.failure?.code
        })),
        job
      })
    )
  }
  const base = await complete(post('@Role1\nchallenge.txt'), 1)
  observe('never-bound', base, control.home)
  expect(base[0].sessionId).toBe(controlMembers[0].sessionId)
  expect(
    await saveGroupWorkspace(groups, {
      groupId: control.groupId,
      expected: 0,
      target: { id: control.id, hostId: serviceId }
    })
  ).toEqual({ revision: 1 })

  const partial = post('@everyone\nchallenge.txt')
  const checkPartial = (result: Awaited<ReturnType<typeof complete>>) => {
    expect(result.map((turn) => turn.botId)).toEqual(controlMembers.map((member) => member.botId))
    expect(result.slice(1).map((turn) => turn.failure?.code)).toEqual([
      'groupWorkspaceReadOnly',
      'groupWorkspaceUnknown'
    ])
    for (const turn of result.slice(1)) {
      expect(executions.has(turn.operationId)).toBe(false)
      expect(sessions.has(turn.sessionId)).toBe(false)
      expect(turn.reply).toBeUndefined()
    }
  }
  const first = await complete(partial, 3)
  checkPartial(first)
  observe('partial-original', first, control.path)
  const beforeReplay = executions.size
  const beforeCreate = ports.create.mock.calls.length
  expect((await groups.send(partial)).turns).toEqual(first)
  await new Promise<void>((resolve) => setImmediate(resolve))
  expect(executions.size).toBe(beforeReplay)
  expect(ports.create.mock.calls).toHaveLength(beforeCreate)
  console.log(
    JSON.stringify({
      control: 'same-id-replay',
      operationId: first[0].operationId,
      newProbes: executions.size - beforeReplay
    })
  )
  const fresh = await complete(post(partial.text), 3)
  checkPartial(fresh)
  observe('partial-new-id', fresh, control.path)
  expect(fresh[0].operationId).not.toBe(first[0].operationId)
  expect(executions.size).toBe(beforeReplay + 1)
  expect(
    await saveGroupWorkspace(groups, { groupId: control.groupId, expected: 1, target: null })
  ).toEqual({ revision: 2 })
  const cleared = await complete(post('@Role1\nchallenge.txt'), 1)
  observe('cleared', cleared, control.home)
  expect(cleared[0].sessionId).toBe(base[0].sessionId)
  for (const path of [control.path, control.home]) {
    const canonical = realpathSync.native(path)
    const expected = [...executions.values()].filter((job) => job.cwd === canonical)
    expect(expected).toHaveLength(2)
    expect(readdirSync(path).sort()).toEqual(
      ['challenge.txt', ...expected.map((job) => job.filename)].sort()
    )
  }
  expect(executions.size).toBe(22)
  const posts = [control.groupId, ...lab.map((room) => room.groupId)].flatMap((id) =>
    groups.store.messages(id, 100)
  )
  for (const job of [...executions.values()].slice(18)) {
    const receipts = posts.filter((message) =>
      message.turns.some((turn) => turn.reply === JSON.stringify(job))
    )
    expect(receipts.map((message) => message.groupId)).toEqual([control.groupId])
  }
}, 20000)

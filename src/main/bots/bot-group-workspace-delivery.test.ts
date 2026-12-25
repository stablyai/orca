import { simulatedExits } from './workspace-stop.test-fixture'
import { structuredMailSource } from '../runtime/orchestration/mailbox/structured-mail/structured-mail-source'
import { sendToBot } from '../runtime/rpc/methods/orchestration/messaging/bot-request-send'
import { journalSubmission, groupTurnSnapshot } from './bot-journal-submission.test-fixture'
import { workerChatPermissionMode } from '../runtime/rpc/methods/orchestration/worker/start/worker-chat-permission'
import { codexStructuredPermissionPolicy } from '../../shared/agent-launch/permissions/codex-permission-policy'
import { isOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address'
import { BOT_GROUP_METHODS } from '../runtime/rpc/methods/bot-groups'
import { readBotGroupPermissionSessions } from './bot-group-permission-sessions'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { workspaceWorker, groupLaunchDirectory } from './bot-workspace-execution'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { StructuredAgentSessionCreateIntentInput } from '../runtime/agent-session/ownership/structured-agent-session-create-adoption'
import { runtimeBotGroups } from './bot-group-runtime'
import { noteBotGroupMemberReply } from './bot-group-latest'
import { makeTestBot } from './bot.test-fixture'
import { botHomeFolder } from './bot-home'

vi.mock('../runtime/construction/bot-subsystems-slot', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  loadBotSubsystems: async () => ({ runtimeBotGroups })
}))
const ports = vi.hoisted(() => ({
  create: vi.fn(),
  host: vi.fn(),
  registry: vi.fn(),
  acting: vi.fn(),
  receiver: vi.fn()
}))
vi.mock('../runtime/rpc/methods/orchestration/messaging/bot-recipient', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  botAddressReach: () => ({}),
  readActingSender: ports.acting,
  receivingBot: ports.receiver
}))
vi.mock('../runtime/rpc/methods/orchestration/messaging/recipient-routing', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  resolveBareOrchestrationRecipient: ({ handle }: { handle: string }) => ({ ok: true, to: handle })
}))
vi.mock(
  '../native-chat/agent-session-wire/host/structured-agent-session-registry',
  async (load) => ({
    ...(await load<Record<string, unknown>>()),
    getStructuredAgentSessionHost: ports.registry
  })
)
vi.mock('../runtime/rpc/methods/structured-agent-session-create-background', () => ({
  createBackgroundStructuredAgentSession: ports.create
}))
vi.mock('./hosts/bot-structured-host', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  requireStructuredHost: ports.host
}))

it('sends a relative name through group delivery and settles a real child result via the reply hook', async () => {
  expect(process.versions.node.split('.')[0]).toBe('24')
  expect(process.versions.electron).toBeUndefined()
  expect(process.versions.bun).toBeUndefined()
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'group-delivery-')))
  const db = new OrchestrationDb(':memory:')
  onTestFinished(() => {
    db.close()
    rmSync(root, { recursive: true, force: true })
  })
  const bot = makeTestBot({
    id: 'rose',
    name: 'Rose',
    folder: 'rose',
    folderWorkspaceId: randomUUID()
  })
  const pine = makeTestBot({
    id: 'pine',
    folder: 'pine',
    name: 'Pine',
    folderWorkspaceId: randomUUID()
  })
  const ash = makeTestBot({
    id: 'ash',
    folder: 'ash',
    name: 'Ash',
    folderWorkspaceId: randomUUID()
  })
  const strict = new Set<string>()
  const targets = [bot, pine, ash]
  const nudges: string[] = []
  const serviceId = randomUUID()
  const sessions = new Map<string, string>()
  const folders = new Map<string, string>()
  const journal = new Map<string, ReturnType<typeof groupTurnSnapshot>>()
  let changed = () => {}
  const runtime = {
    lookAround: {
      botOfLook: (id: string) => (strict.has(id) ? pine.id : null),
      botOfTidyUp: () => null
    },
    getExternalConversationSeam: () => undefined,
    notifyMessageArrived: (to: string) => nudges.push(to),
    getOrchestrationDb: () => db,
    getExistingOrchestrationDbForReceipts: () => db,
    notifyBotGroupsChanged: () => changed(),
    readStoreInstallationId: async () => serviceId,
    readMachineName: () => 'Fixture device',
    showManagedTerminalWorkspace: async (selector: string) => ({
      id: selector.slice(3),
      path: folders.get(selector.slice(3)),
      hostId: 'local'
    }),
    requireStore: () => ({
      getSettings: () => ({}),
      getRepos: () => [],
      getAllWorktreeMetaForHost: () => ({}),
      getFolderWorkspaces: () =>
        Array.from(folders, ([id, path]) => ({
          id: id.slice(7),
          name: 'Atlas',
          folderPath: path,
          isArchived: false
        }))
    }),
    bots: { enabled: () => true, assertEnabled: () => {}, list: () => targets }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fixture supplies only local group ports, no desktop or provider.
  const groups = runtimeBotGroups(runtime as unknown as OrcaRuntimeService)
  const read = BOT_GROUP_METHODS.find((m) => m.name === 'bots.groups.workspace.read')
  const save = BOT_GROUP_METHODS.find((m) => m.name === 'bots.groups.workspace.save')
  if (!read || !save) {
    throw new Error('The group workspace RPC is missing')
  }
  const owner = { runtime: groups.runtime, caller: { kind: 'desktop' as const } }
  ports.create.mockImplementation(
    async (
      args: StructuredAgentSessionCreateIntentInput & {
        caller: { callerKey: string }
        options: { permissionMode: string }
      }
    ) => {
      const bot = targets.find((b) => `bot:${b.id}` === args.caller.callerKey)!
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
  const executions: string[] = []
  const exits = simulatedExits()
  const cancelled: string[] = []
  const originalSeats = new Set<string>()
  const pineSeats = new Set<string>()
  const modes = new Map<string, string>()
  const fixtureHost = {
    hasChildWorkOpen: () => false,
    serialize: exits.serialize,
    reads: {
      workspaceStopChild: exits.child,
      hasLiveChild: () => false,
      agentStarting: () => false,
      childLaunchPermissionMode: (id: string) => modes.get(id)
    },
    cancel: async (
      _caller: unknown,
      { envelope }: { envelope: { sessionId: string; clientOperationId: string } }
    ) => {
      cancelled.push(envelope.sessionId)

      exits.observe(envelope.sessionId, envelope.clientOperationId)
      return { ok: true, value: { cancelled: true } }
    },
    conversation: async () => ({ journal: { queuedMessages: { list: async () => [] } } }),
    deps: {
      adapter: {},
      store: {
        listConversations: () => [],
        deletedChats: { hasSession: () => false },
        isSessionUnreadable: () => false,
        getRecord: (id: string) =>
          sessions.has(id) || originalSeats.has(id)
            ? {
                lease: { runtimeFence: 1 },
                provider: bot.agent,
                permissionMode: modes.get(id) ?? 'ask',
                location: {
                  workspaceId: `folder:${(pineSeats.has(id) || db.getWorkspaceSession(id)?.botId === pine.id ? pine : bot).folderWorkspaceId}`,
                  executionHostId: 'local'
                }
              }
            : undefined,
        getConversation: (id: string) =>
          sessions.has(id) ? { sessionId: id, launchDirectory: sessions.get(id) } : null,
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
      if (!cwd || filename !== 'input.txt') {
        throw new Error('Expected only a relative filename')
      }
      executions.push(clientOperationId)
      const child = spawnSync(
        process.execPath,
        [
          '-e',
          `const fs=require('node:fs');const value=fs.readFileSync(process.argv[1],'utf8');fs.writeFileSync('result-'+process.pid+'.txt',value,{flag:'wx'});console.log(JSON.stringify({cwd:process.cwd(),value,node:process.version}))`,
          filename
        ],
        { cwd, encoding: 'utf8', env: {} }
      )
      expect(child.status).toBe(0)
      const evidence = JSON.parse(child.stdout)
      expect(evidence.cwd).toBe(realpathSync.native(cwd))
      console.log('Node probe', child.pid, evidence, sessionId, clientOperationId)
      expect(readFileSync(join(cwd, `result-${child.pid}.txt`), 'utf8')).toBe(evidence.value)
      journal.set(
        sessionId,
        groupTurnSnapshot(clientOperationId, 'success', {
          kind: 'message',
          role: 'assistant',
          blocks: [{ type: 'text', text: evidence.value }]
        })
      )
      await noteBotGroupMemberReply(groups.runtime, sessionId, clientOperationId)
      return { ok: true, value: { clientMessageId: clientOperationId } }
    }
  }
  ports.host.mockResolvedValue(fixtureHost)
  ports.registry.mockReturnValue(fixtureHost)
  const scenarios = ['West', 'East', 'Unbound'].map((name) => {
    const path = name === 'Unbound' ? botHomeFolder(bot) : join(root, name)
    mkdirSync(path, { recursive: true })
    const value = randomUUID()
    writeFileSync(join(path, 'input.txt'), value, { flag: 'wx' })
    return { name, path, value }
  })
  for (const { name, path, value } of scenarios) {
    const groupId = randomUUID()
    const seat = `bot-group-member-${randomUUID()}`
    const other = `bot-group-member-${randomUUID()}`
    const noAccess = `bot-group-member-${randomUUID()}`
    pineSeats.add(other)
    strict.add(other)
    originalSeats.add(other)
    originalSeats.add(seat)
    groups.store.put({
      id: groupId,
      name,
      folder: `group-${name}`,
      hostId: 'local',
      revision: 1,
      createdAt: 1,
      folderWorkspaceId: randomUUID(),
      members: [
        { botId: bot.id, sessionId: seat },
        { botId: pine.id, sessionId: other },
        { botId: ash.id, sessionId: noAccess }
      ],
      replyMode: { kind: 'bot', botId: bot.id }
    })
    if (name === 'Unbound') {
      sessions.set(seat, path)
    } else {
      const id = `folder:${randomUUID()}`
      folders.set(id, path)
      const target = { id, hostId: serviceId }
      const key = read.params.parse({ groupId })
      await expect(read.handler(key, { runtime: groups.runtime })).rejects.toThrow()
      expect(await read.handler(key, owner)).toMatchObject({
        revision: 0,
        target: null,
        folders: expect.arrayContaining([expect.objectContaining({ id, path })])
      })
      const write = save.params.parse({ groupId, target, expected: 0 })
      await expect(
        save.handler({ ...write, target: { ...target, hostId: 'foreign' } }, owner)
      ).rejects.toThrow()
      expect(await save.handler(write, owner)).toEqual({ revision: 1 })
      expect(await save.handler(write, owner)).toEqual({ conflict: true })
      expect(await read.handler(key, owner)).toMatchObject({ revision: 1, target })
    }
    // A strict read-only seat and an unverified seat do not block the selected recipient.
    const messageId = randomUUID()
    const done = Promise.withResolvers<void>()
    changed = () => {
      const turn = groups.store.message(messageId)?.turns[0]
      if (turn && groups.store.pendingContext(turn.operationId) === null) {
        done.resolve()
      }
    }
    const rpc = BOT_GROUP_METHODS.find((m) => m.name === 'bots.groups.send')!
    await rpc.handler(
      rpc.params.parse({
        groupId,
        messageId,
        revision: 1,
        text: name === 'East' ? '@Rose\ninput.txt' : 'input.txt',
        followUps: 'queue'
      }),
      { runtime: groups.runtime, caller: { kind: 'desktop' } }
    )
    await done.promise
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(groups.deliveries.size).toBe(0)
    const stored = groups.store.message(messageId)
    expect(stored?.turns[0].error).toBeUndefined()
    expect(stored?.turns[0].reply).toEqual(value)
    expect(stored?.groupId).toBe(groupId)
    expect(stored?.turns.map((t) => t.botId)).toEqual([bot.id])
    const execution = stored!.turns[0].sessionId
    expect(groups.store.memberOf(execution)?.group.id).toBe(groupId)
    const permissions = readBotGroupPermissionSessions(groups.runtime)
    expect(permissions.byBotId.get(bot.id)).toContain(execution)
    if (name !== 'Unbound') {
      const op = stored!.turns[0].operationId
      const count = executions.length
      expect(
        db.db
          .prepare(
            "UPDATE bot_workspace_receipts SET status='pending' WHERE operation=? AND status='stored'"
          )
          .run(op).changes
      ).toBe(1)
      await noteBotGroupMemberReply(groups.runtime, execution, op)
      expect(groups.store.message(messageId)?.turns[0].reply).toBe(value)
      expect(executions.length).toBe(count)
      expect(
        db.db
          .prepare(
            "SELECT operation,turn_id,root,group_id FROM bot_workspace_receipts WHERE status='stored' AND operation=?"
          )
          .all(op)
      ).toEqual([{ operation: op, turn_id: op, root: messageId, group_id: groupId }])
      const key = read.params.parse({ groupId })
      const { target } = await read.handler(key, owner)
      expect(workspaceWorker(db, execution, 'codex')).toBe(`id:${target?.id}`)
      bot.paused = true
      expect(() => workspaceWorker(db, execution, 'codex')).toThrow()
      expect((await read.handler(key, owner)).folders.length).toBeGreaterThan(0)
      bot.paused = false
      modes.set(execution, 'full-access')
      expect(() => workspaceWorker(db, execution, 'codex')).toThrow()
      modes.set(execution, 'ask')
      expect(workspaceWorker(db, execution, 'codex')).toBe(`id:${target?.id}`)
      originalSeats.delete(seat)
      expect(() => workspaceWorker(db, execution, 'codex')).toThrow()
      originalSeats.add(seat)
    }
    if (name === 'East') {
      const before = executions.length
      const all = randomUUID()
      const wait = Promise.withResolvers<void>()
      changed = () => {
        const rows = groups.store.message(all)?.turns
        if (
          rows?.length === 3 &&
          rows.every(
            (t) => groups.store.pendingContext(t.operationId) === null && (t.error || t.reply)
          )
        ) {
          wait.resolve()
        }
      }
      await rpc.handler(
        rpc.params.parse({
          groupId,
          messageId: all,
          revision: 1,
          text: '@everyone\ninput.txt',
          followUps: 'queue'
        }),
        owner
      )
      await wait.promise
      await new Promise<void>((resolve) => setImmediate(resolve))
      const rows = groups.store.message(all)!.turns
      expect(rows.map((t) => t.botId)).toEqual(['rose', 'pine', 'ash'])
      expect(rows[0].reply).toBe(value)
      expect(rows[1].failure?.code).toBe('groupWorkspaceReadOnly')
      expect(rows[2].failure?.code).toBe('groupWorkspaceUnknown')
      expect(executions.slice(before)).toEqual([rows[0].operationId])
      const calls = ports.create.mock.calls.length
      const replay = rpc.params.parse({
        groupId,
        messageId: all,
        revision: 1,
        text: '@everyone\ninput.txt',
        followUps: 'queue'
      })
      await rpc.handler(replay, owner)
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(groups.deliveries.size).toBe(0)
      expect(groups.store.message(all)!.turns).toEqual(rows)
      expect(executions.slice(before)).toEqual([rows[0].operationId])
      expect(ports.create.mock.calls).toHaveLength(calls)
      expect(stored!.turns[0].operationId).not.toBe(rows[0].operationId)
      console.log(
        'Partial delivery and replay',
        rows.map((t) => [t.botName, t.failure?.code ?? 'completed']),
        executions.length - before
      )
      for (const denied of rows.slice(1)) {
        expect(denied.error).toBeTruthy()
        expect(denied.error).not.toContain(path)
        expect(sessions.has(denied.sessionId)).toBe(false)
      }
      const fresh = randomUUID()
      const settled = Promise.withResolvers<void>()
      changed = () => {
        const turns = groups.store.message(fresh)?.turns
        if (turns?.length === 3 && turns.every((t) => t.error || t.reply)) {
          settled.resolve()
        }
      }
      await rpc.handler({ ...replay, messageId: fresh }, owner)
      await settled.promise
      await new Promise<void>((resolve) => setImmediate(resolve))
      const again = groups.store.message(fresh)!.turns
      expect(again[0].operationId).not.toBe(rows[0].operationId)
      expect(again[0].reply).toBe(value)
      expect(executions.slice(before)).toEqual([rows[0].operationId, again[0].operationId])
      expect(again.slice(1).map((t) => [t.botId, t.error, t.failure?.code])).toEqual(
        rows.slice(1).map((t) => [t.botId, t.error, t.failure?.code])
      )
      expect(ports.create.mock.calls).toHaveLength(calls)
      console.log('Same text, fresh message', all, fresh, executions.slice(before))
      console.log(
        'Everyone: Rose approved through the fixture, Pine read-only refused, Ash unverified refused'
      )
    }
    if (name === 'West') {
      const source = stored!.turns[0]
      const scope = () => groups.peerScope(execution, pine.id, { rootItemId: source.operationId })
      await expect(scope()).rejects.toThrow('read-only')
      await expect(
        groups.peerScope(execution, ash.id, { rootItemId: source.operationId })
      ).rejects.toThrow('verify')
      expect(nudges).toHaveLength(0)
      strict.delete(other)
      originalSeats.delete(other)
      await expect(scope()).rejects.toThrow('verify')
      originalSeats.add(other)
      modes.set(other, 'full-access')
      await expect(scope()).rejects.toThrow('authorized')
      modes.set(other, 'ask')
      const explicit = workerChatPermissionMode({ agent: 'codex', mode: 'ask' }, 'codex', {})
      expect(explicit).toBe('ask')
      expect(codexStructuredPermissionPolicy('ask')).toEqual({
        sandbox: 'read-only',
        approvalPolicy: 'on-request',
        approvalsReviewer: 'user'
      })
      const handoff = async (
        from: string,
        operation: string,
        expected: (typeof scenarios)[number],
        index: number
      ) => {
        if (!isOrcaSessionId(from)) {
          throw new Error('Not a session')
        }
        const address = `orca_session_id:${from}`
        ports.acting.mockResolvedValue({
          bot,
          sessionId: from,
          conversation: null,
          turn: {
            rootItemId: operation,
            requestIds: [],
            askers: [{ kind: 'owner' }],
            askedBy: [],
            request: 'input.txt'
          }
        })
        ports.receiver.mockResolvedValue({ bot: pine, via: 'alias', chat: null })
        const msg = randomUUID()
        const mail = {
          sender: { address, terminalHandle: null, paneKey: null, orcaSessionId: from },
          from: address,
          to: 'bot:Pine',
          messageId: msg,
          params: { subject: `Pass ${index}`, type: 'handoff' as const, body: 'input.txt' },
          routing: { run: undefined }
        }
        await sendToBot(owner, mail)
        const row = db.getMessageById(msg)!
        const peer = JSON.parse(db.getBotRequest(msg)!.record).group.targetSessionId
        expect(row.type).toBe('handoff')
        expect(row.to_handle).toBe(`orca_session_id:${peer}`)
        expect(nudges.length).toBe(index)
        expect(nudges.at(-1)).toBe(row.to_handle)
        expect(sessions.get(peer)).toBe(expected.path)
        const wake = randomUUID()
        const origin = structuredMailSource({
          db,
          mailboxHandle: row.to_handle,
          dispatchId: null,
          batch: [row],
          senderSnapshot: () => ({ name: null, agent: null })
        })
        groups.reserveMailTurn({
          sessionId: peer,
          operationId: wake,
          dispatchId: null,
          expectedRuntimeFence: 1,
          stillOwed: () => true,
          body: { kind: 'message', role: 'user', blocks: [], from: origin }
        })
        groups.assertQueuedMessageAllowed(peer, wake)
        const probe = spawnSync(
          process.execPath,
          [
            '-e',
            `const fs=require('node:fs'),data=fs.readFileSync(process.argv[1],'utf8');fs.writeFileSync(process.argv[2],data,{flag:'wx'});console.log(JSON.stringify([process.cwd(),data]))`,
            row.body!,
            `peer-${index}`
          ],
          { cwd: sessions.get(peer), env: {}, encoding: 'utf8' }
        )
        expect(probe.status).toBe(0)
        const [cwd, value] = JSON.parse(probe.stdout)
        expect([cwd, value]).toEqual([expected.path, expected.value])
        expect(readFileSync(join(expected.path, `peer-${index}`), 'utf8')).toBe(value)
        journal.set(
          peer,
          groupTurnSnapshot(wake, 'success', {
            kind: 'message',
            role: 'assistant',
            blocks: [{ type: 'text', text: value }]
          })
        )
        await noteBotGroupMemberReply(groups.runtime, peer, wake)
        const lines = groups.store
          .messages(groupId)
          .filter((m) => m.turns.some((t) => t.operationId === wake))
        expect(lines).toHaveLength(1)
        expect(lines[0].turns[0]).toMatchObject({ botId: pine.id, reply: value })
        expect(lines[0].rootRequestId).toBe(groups.store.operationMessage(operation)?.id)
        console.log('Handoff', index, probe.pid, cwd, value, groupId, from, peer, wake)
      }
      await handoff(execution, source.operationId, scenarios[0], 1)
      const east = `folder:${randomUUID()}`
      folders.set(east, scenarios[1].path)
      await save.handler({ groupId, expected: 1, target: { id: east, hostId: serviceId } }, owner)
      await handoff(execution, source.operationId, scenarios[0], 2)
      const next = randomUUID()
      const wait = Promise.withResolvers<void>()
      changed = () => {
        if (groups.store.message(next)?.turns[0].reply) {
          wait.resolve()
        }
      }
      await rpc.handler(
        rpc.params.parse({
          groupId,
          messageId: next,
          revision: 1,
          text: 'input.txt',
          followUps: 'queue'
        }),
        owner
      )
      await wait.promise
      await new Promise<void>((resolve) => setImmediate(resolve))
      const newer = groups.store.message(next)!.turns[0]
      await handoff(newer.sessionId, newer.operationId, scenarios[1], 3)
    }
    await groups.stop(groupId)
    expect(cancelled).toContain(execution)
    expect(() =>
      groups.assertQueuedMessageAllowed(execution, stored!.turns[0].operationId)
    ).toThrow()

    console.log(
      'Reply settled',
      groupId,
      messageId,
      stored?.turns[0].operationId,
      stored?.turns[0].reply
    )
  }
  expect(ports.create).toHaveBeenCalledTimes(5)
})

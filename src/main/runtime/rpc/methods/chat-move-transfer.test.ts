import { randomUUID, createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { botsRootFolder } from '../../../bots/workspaces/bot-home'
import {
  chatMovePath,
  discardChatFile,
  readChatChunk,
  stageChatChunk
} from '../../../native-chat/agent-session-journal/forks/chat-move-file'
import { chatMoveInstallHeld } from '../../../updater/lifecycle/chat-move-install-hold'
import type { RpcContext } from '../core'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import { sendBotFolder, transferStep, withChatTransfer } from './chat-move-transfer'
import { CHAT_MOVE_METHODS } from './chat-move'
import { checkChatMove } from './chat-move-check'

const here = randomUUID()
const mocks = vi.hoisted(() => ({ snapshot: vi.fn(), host: vi.fn() }))
vi.mock('../../agent-session/launch/structured-agent-availability', () => ({
  structuredAgentChatProgramInstalled: async () => true
}))
vi.mock('../../hosts/platform-probe/host-descriptor', () => ({
  knownHostInstallationId: () => 'this-computer',
  loadOrCreateHostInstallationId: async () => here
}))
vi.mock('../../environments/catalog/runtime-environment-registry-root', () => ({
  getRuntimeEnvironmentRegistryRoot: () => ''
}))
vi.mock('../../hosts/management/remote-server-updater', () => ({
  getRemoteServerUpdaterSnapshot: mocks.snapshot
}))
vi.mock('./structured-sessions/creation/structured-agent-session-gate', () => ({
  requireInstalledStructuredHost: mocks.host,
  structuredCallerFor: () => ({ callerKey: 'person' }),
  requireStructuredAgentAudience: () => {}
}))

it('cancelling after the last write but before the lock leaves neither computer a chat file', async () => {
  const root = await mkdtemp(join(tmpdir(), 'move-'))
  try {
    const identity = {
      installationId: randomUUID(),
      targetInstallationId: randomUUID(),
      sessionId: 'old-chat',
      targetSessionId: randomUUID()
    }
    const source = join(root, identity.installationId)
    const target = join(root, identity.targetInstallationId)
    const bytes = Buffer.alloc(400000, 1)
    const file = {
      id: randomUUID(),
      byteLength: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex')
    }
    const abort = new AbortController()
    await mkdir(join(source, 'chat-moves'), { recursive: true })
    await writeFile(chatMovePath(source, file, 'out'), bytes)
    const run = withChatTransfer(
      async ({ step, installationId }, signal) => {
        signal.throwIfAborted()
        const dir = join(root, installationId)
        switch (step.action) {
          case 'hold':
            return { ok: true }
          case 'pack':
            return { file, proof: file.sha256 }
          case 'read':
            return readChatChunk(dir, step.file, step.offset)
          case 'stage': {
            const result = await stageChatChunk(dir, step.file, step.offset, step.data)
            if (result.size === bytes.length) {
              abort.abort(new Error('lost connection'))
            }
            return result
          }
          case 'release':
            await discardChatFile(dir, file)
            return { ok: true }
          case 'prepare':
          case 'pack-bot':
          case 'unpack-bot':
            throw new Error(`unexpected ${step.action}`)
        }
      },
      identity,
      { from: null, to: null, project: null, held: [], repoId: null },
      abort.signal,
      async () => 'locked'
    )
    await expect(run).rejects.toThrow('lost connection')
    expect(await readdir(join(source, 'chat-moves'))).toEqual([])
    expect(await readdir(join(target, 'chat-moves'))).toEqual([])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

/** A desktop's own request, with no mail, task or worker in the way. */
function moveContext(listing?: unknown) {
  const db = {
    inbox: { hasUnreadMessages: () => false },
    dispatchLookup: {
      getActiveDispatchForIdentity: () => null,
      getActiveDispatchForTerminal: () => null,
      hasRecordedStructuredWorkerSession: () => false
    },
    runs: { runsBoundToCoordinator: () => [] },
    dispatches: { listDispatchesCreatedByAny: () => [] },
    workerTerminals: {
      getWorkerTerminalResourceByProcessIncarnation: () => null,
      listWorkerTerminals: () => []
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: chatMove.step reads only these parts here
  return {
    caller: { kind: 'desktop' },
    connectionId: 'conn-1',
    runtime: {
      parts: {
        host: { getRuntimeId: () => '', requireStore: () => null },
        chatHost: { structuredAgentModelCatalog: () => ({ read: async () => listing }) },
        bots: { records: { list: () => [] } },
        events: {
          subscriptions: { registerOwned: () => ({ releaseIfCurrent: () => {} }) }
        },
        orchestration: { getOrchestrationDb: () => db }
      }
    }
  } as unknown as RpcContext
}

describe('files of a move on this computer', () => {
  const bytes = Buffer.from('chat')
  const piece = () => ({
    id: randomUUID(),
    byteLength: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex')
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these steps only read the runtime id
  const ctx = { runtime: { parts: { host: { getRuntimeId: () => '' } } } } as unknown as RpcContext
  let root: string
  const step = (id: string, action: Parameters<typeof transferStep>[1]['step']) =>
    transferStep(ctx, { id, installationId: here, step: action }, new AbortController().signal)
  const stage = (id: string, file: ReturnType<typeof piece>) =>
    step(id, { action: 'stage', file, offset: 0, data: bytes.toString('base64') })
  const host = () => ({ deps: { journalDatabase: { stateDirectory: root } } })
  const files = () => readdir(join(root, 'chat-moves'))

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'move-'))
    await mkdir(join(root, 'chat-moves'))
    mocks.snapshot.mockResolvedValue({ status: { state: 'idle' } })
    mocks.host.mockImplementation(async () => host())
  })
  afterEach(async () => {
    mocks.host.mockReset()
    await rm(root, { recursive: true, force: true })
  })

  const pin = { model: 'claude-opus-5-6[1m]', effort: 'medium', fastMode: 'false' }
  const base = { origin: 'live', models: [{ id: 'claude-opus-5-6' }], defaultModel: 'sonnet' }

  const moveAgents = { definition: () => ({ restingOptions: { acceptsKey: () => true } }) }

  async function checkArrival(
    agent: 'claude' | 'codex',
    options: Record<string, string>,
    listing: unknown
  ) {
    mocks.host.mockResolvedValueOnce({
      deps: {
        ...host().deps,
        agents: moveAgents
      }
    })
    return checkChatMove(
      moveContext(listing),
      { installationId: here, agent, options, projects: [], commits: [], permissionMode: 'ask' },
      new AbortController().signal
    )
  }

  it('keeps the long-context model and effort when only the base is listed', async () => {
    expect(await checkArrival('claude', pin, base)).toMatchObject({
      modelChanged: false,
      options: { ...pin, permissionMode: 'ask' }
    })
  })

  it('preserves aliases, unknown listings and custom models without pinning defaults', async () => {
    const alias = { ...base, models: [{ id: 'opus', resolvedModel: pin.model }] }
    const custom = { model: 'team/custom', effort: 'high' }
    for (const listing of [alias, { origin: 'unknown', models: [] }]) {
      expect(await checkArrival('claude', pin, listing)).toMatchObject({
        options: pin,
        modelChanged: false
      })
    }
    expect(await checkArrival('codex', custom, { origin: 'live', models: [] })).toMatchObject({
      options: custom,
      modelChanged: false
    })
    const unpinned = await checkArrival('claude', {}, base)
    expect('options' in unpinned && unpinned.options).toEqual({ permissionMode: 'ask' })
  })

  it('drops a malformed saved value without losing the model or effort', async () => {
    const record = {
      location: { executionHostId: 'local', workspaceId: FLOATING_TERMINAL_WORKTREE_ID },
      provider: 'claude',
      options: { model: 'opus', effort: 'high', fastMode: 'on' }
    }
    mocks.host.mockResolvedValueOnce({
      currentWork: async () => null,
      hasChildWorkOpen: () => false,
      startingSessionIds: () => [],
      deps: {
        ...host().deps,
        agents: moveAgents,
        store: {
          requireWritableRecord: () => record,
          getConversation: () => record,
          latestClearedFrom: () => null
        }
      }
    })
    const source = await checkChatMove(
      moveContext(),
      { installationId: here, sessionId: randomUUID() },
      new AbortController().signal
    )
    expect('options' in source && source.options).toEqual({ model: 'opus', effort: 'high' })
  })

  it("sends a bot's home whole, keeps it for the move and leaves no file of the transfer", async () => {
    const botId = randomUUID()
    const move = {
      moveId: randomUUID(),
      botId,
      installationId: randomUUID(),
      targetInstallationId: here,
      account: 'ada'
    }
    const bots = join(root, 'bots')
    const memory = 'I know this. '.repeat(50_000)
    await mkdir(join(bots, 'scout'), { recursive: true })
    await writeFile(join(bots, 'scout', 'MEMORY.md'), memory)
    for (const name of ['SOUL.md', 'bot.json']) {
      await writeFile(join(bots, 'scout', name), '{}')
    }
    const taken: unknown[] = []
    const keepHome = async (
      input: unknown,
      copy: number,
      unpack: (to: string, records: string) => unknown
    ) => {
      if (taken.length) {
        throw new Error('bot_move_changed')
      }
      taken.push(input, copy)
      return unpack(join(root, 'arrived'), join(root, 'records'))
    }
    const list = () => [{ id: botId, folder: 'scout', folderWorkspaceId: 'home' }]
    const none = () => []
    const store = {
      getFolderWorkspaces: none,
      listAutomations: none,
      getAutomationRunsSnapshot: none,
      parts: { automations: { automationClocks: () => ({}) } }
    }
    const host = { getRuntimeId: () => '', requireStore: () => store }
    const botConversationActsFor = { listBotConversationActsFor: () => new Map() }
    const orchestration = { getOrchestrationDb: () => ({ botConversationActsFor }) }
    const botItems = {
      existingStore: async () => null,
      chatRootOf: (id: string) => `root of ${id}`
    }
    const changes = { history: async () => [] }
    const shareRoles = { teamOf: () => undefined, readable: () => true }
    const records = { list, arrivals: { keepHome }, memory: changes, shareRoles }
    const lookAround = {
      get: () => ({ runs: [], suggestions: [], dismissals: [] }),
      assertRead: () => {}
    }
    const commands = { automations: { getWebhooks: () => null } }
    const getConnectorCloud = () => ({ signedInAccount: () => move.account })
    const moving = { records, botItems, lookAround, getConnectorCloud }
    const both = { host, orchestration, commands, bots: moving }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these steps only read the bots, the store and the runtime id
    const withBots = { runtime: { parts: both } } as unknown as RpcContext
    installFakeAppEnvironment({ getPath: () => root })
    expect(botsRootFolder()).toBe(bots)
    // Another copy of the module, as the other computer has.
    vi.resetModules()
    const source = await import('./chat-move-transfer')
    const send = (copy: number) =>
      sendBotFolder(
        async (params, signal) => {
          const there = params.installationId === here
          const stateDirectory = join(root, there ? 'target' : 'source')
          await mkdir(join(stateDirectory, 'chat-moves'), { recursive: true })
          mocks.host.mockResolvedValue({ deps: { journalDatabase: { stateDirectory } } })
          const run = there ? transferStep : source.transferStep
          return run(withBots, { ...params, installationId: here }, signal)
        },
        { move, copy, sessionIds: ['chat'] },
        { from: null, to: null },
        new AbortController().signal
      )
    expect(await send(3)).toEqual({ leftOut: [] })
    expect(taken).toEqual([move, 3])
    expect(await readFile(join(root, 'arrived', 'MEMORY.md'), 'utf8')).toBe(memory)
    const sent = JSON.parse(await readFile(join(root, 'records'), 'utf8'))
    expect(sent).toMatchObject({ items: null, chats: { chat: 'root of chat' } })
    expect(await send(3)).toEqual({ reason: 'changed' })
    await rm(join(bots, 'scout', 'SOUL.md'))
    expect(await send(4)).toEqual({ reason: 'absent', path: 'SOUL.md' })
    for (const side of ['source', 'target']) {
      expect(await readdir(join(root, side, 'chat-moves'))).toEqual([])
    }
  })

  it('lets an install that already runs go on when it refuses a move', async () => {
    const id = randomUUID()
    mocks.snapshot.mockResolvedValue({ status: { state: 'downloaded', installing: true } })
    expect(await step(id, { action: 'hold' })).toEqual({ reason: 'updating' })
    expect(chatMoveInstallHeld()).toBe(false)
    await step(id, { action: 'release' })
  })

  it('writes no late piece once the move was released', async () => {
    const id = randomUUID()
    await step(id, { action: 'hold' })
    const ready = Promise.withResolvers<void>()
    mocks.host.mockImplementationOnce(async () => {
      await ready.promise
      return host()
    })
    const late = stage(id, piece())
    await vi.waitFor(() => expect(mocks.host).toHaveBeenCalled())
    await step(id, { action: 'release' })
    ready.resolve()
    expect(await late).toEqual({ reason: 'changed' })
    expect(await files()).toEqual([])
  })

  it('removes the files on a second release when the first one failed', async () => {
    const id = randomUUID()
    await step(id, { action: 'hold' })
    await stage(id, piece())
    mocks.host.mockRejectedValueOnce(new Error('busy'))
    expect(await step(id, { action: 'release' })).toEqual({ reason: 'invalid' })
    expect(await stage(id, piece())).toEqual({ reason: 'changed' })
    expect(await files()).toHaveLength(1)
    expect(await step(id, { action: 'release' })).toEqual({ ok: true })
    expect(await files()).toEqual([])
  })

  it('never lets one move take over and delete the file of another', async () => {
    const [first, second] = [randomUUID(), randomUUID()]
    const file = piece()
    await step(first, { action: 'hold' })
    await step(second, { action: 'hold' })
    expect(await stage(first, file)).toEqual({ size: bytes.length })
    expect(await stage(second, file)).toEqual({ reason: 'changed' })
    await step(second, { action: 'release' })
    expect(await files()).toEqual([`in-${file.id}`])
    await step(first, { action: 'release' })
    expect(await files()).toEqual([])
  })

  it('continues the released chat when retry stopSource rejects on currentWork', async () => {
    const stepMethod = CHAT_MOVE_METHODS.find((m) => m.name === 'chatMove.step')!
    const identity = {
      installationId: here,
      targetInstallationId: randomUUID(),
      sessionId: 'chat-retry',
      targetSessionId: randomUUID()
    }
    const cut = {
      work: { kind: 'turn' as const, id: 'turn-1' },
      latestUserItemId: null,
      clientMessageId: 'msg-1'
    }
    let locked: ({ state: 'locked'; cut: typeof cut } & typeof identity) | null = {
      ...identity,
      state: 'locked',
      cut
    }
    const continueAfterMove = vi.fn(async () => {})
    const currentWork = vi.fn(async () => {
      throw new Error('sql reader failed')
    })
    mocks.host.mockResolvedValue({
      serialize: async (_id: string, fn: () => Promise<unknown>) => fn(),
      hasSession: () => false,
      publishConversationName: () => {},
      currentWork,
      continueAfterMove,
      deps: {
        store: {
          chatMove: () => locked,
          moveChat: async () => {
            locked = null
            return 'released'
          },
          requireWritableRecord: () => ({
            location: {
              executionHostId: 'local',
              workspaceId: 'floating-terminal-worktree',
              workspaceKind: 'git-worktree'
            }
          }),
          getConversation: () => undefined
        }
      }
    })
    const rpcCtx = moveContext()
    const emitted: unknown[] = []
    await stepMethod.handler(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stepMethod is chatMove.step whose params are ChatMoveStep
      { ...identity, action: 'finish', answer: 'cancelled', retry: randomUUID() } as never,
      rpcCtx,
      (value: unknown) => emitted.push(value)
    )
    expect(currentWork).toHaveBeenCalledTimes(1)
    expect(continueAfterMove).toHaveBeenCalledWith(identity.sessionId, cut, 'here')
    expect(emitted).toEqual([
      'checking',
      { state: 'released', retryFailure: 'invalid', outcome: 'pending' }
    ])
  })

  // A refused second lock calls off every move of a chat that worked on while it was copied.
  it('locks a stopped chat after a newer copy when it changed since the first', async () => {
    const stepMethod = CHAT_MOVE_METHODS.find((m) => m.name === 'chatMove.step')!
    const identity = {
      installationId: here,
      targetInstallationId: randomUUID(),
      sessionId: 'chat-changed',
      targetSessionId: randomUUID()
    }
    const copied = 'a'.repeat(64)
    const newer = 'b'.repeat(64)
    const store = {
      chatMove: () => null,
      moveChat: async ({ proof }: { proof: string }) => (proof === newer ? 'locked' : 'changed'),
      getRecord: () => ({}),
      requireWritableRecord: () => ({
        location: {
          executionHostId: 'local',
          workspaceId: FLOATING_TERMINAL_WORKTREE_ID,
          workspaceKind: 'git-worktree'
        }
      }),
      getConversation: () => undefined
    }
    mocks.host.mockResolvedValue({
      serialize: async (_id: string, run: () => Promise<unknown>) => run(),
      withClosedMoveJournal: async (_id: string, run: () => Promise<unknown>) => run(),
      currentWork: async () => undefined,
      publishedWork: () => undefined,
      publishConversationName: () => {},
      continueAfterMove: async () => {},
      stopForMove: async () => ({ agent: 'gone', commands: 'gone', stopped: true }),
      deps: { store }
    })
    const ctx = moveContext()
    const ask = async (params: object) => {
      const emitted: unknown[] = []
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stepMethod is chatMove.step whose params are ChatMoveStep
      await stepMethod.handler({ ...identity, ...params } as never, ctx, (value: unknown) =>
        emitted.push(value)
      )
      return emitted.at(-1)
    }
    expect(await ask({ action: 'stop', confirm: true })).toEqual({ state: 'stopped' })
    const lock = { action: 'lock', label: 'Mac mini' }
    expect(await ask({ ...lock, proof: copied })).toEqual({ reason: 'changed' })
    expect(await ask({ ...lock, proof: newer })).toMatchObject({ state: 'locked' })
    await ask({ action: 'end' })
  })
})

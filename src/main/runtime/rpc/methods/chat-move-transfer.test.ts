import { randomUUID, createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  chatMovePath,
  discardChatFile,
  readChatChunk,
  stageChatChunk
} from '../../../native-chat/agent-session-journal/forks/chat-move-file'
import { chatMoveInstallHeld } from '../../../updater/lifecycle/chat-move-install-hold'
import type { RpcContext } from '../core'
import { transferStep, withChatTransfer } from './chat-move-transfer'
import { CHAT_MOVE_METHODS } from './chat-move'
import { startMove } from './chat-move-driver'
import { checkBothHosts } from './chat-move-check'

const here = randomUUID()
const mocks = vi.hoisted(() => ({ readCheck: vi.fn(), snapshot: vi.fn(), host: vi.fn() }))
vi.mock('../../agent-session/launch/structured-agent-availability', () => ({
  structuredAgentChatProgramInstalled: async () => true
}))
vi.mock('./chat-move-remote', () => ({
  readCheck: mocks.readCheck,
  withRemoteHost: (
    id: string,
    _local: string,
    signal: AbortSignal,
    run: (id: string, signal: AbortSignal) => Promise<unknown>
  ) => run(id, signal)
}))

vi.mock('../../hosts/platform-probe/host-descriptor', () => ({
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
            throw new Error('unexpected workspace')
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
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow test harness for local chat move steps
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

  const pin = { model: 'claude-opus-5-6[1m]', effort: 'medium', fastMode: 'false' }
  const base = { origin: 'live', models: [{ id: 'claude-opus-5-6' }], defaultModel: 'sonnet' }

  const moveAgents = { definition: () => ({ restingOptions: { acceptsKey: () => true } }) }

  async function checkArrival(agent: string, options: Record<string, string>, listing: unknown) {
    const remote = randomUUID()
    mocks.readCheck.mockResolvedValueOnce({
      side: 'source',
      installationId: remote,
      agent,
      options,
      projects: [],
      commits: [],
      permissionMode: 'ask'
    })
    mocks.host.mockResolvedValueOnce({
      deps: {
        ...host().deps,
        agents: moveAgents
      }
    })
    return checkBothHosts(
      moveContext(listing),
      { from: randomUUID(), to: null, sessionId: randomUUID() },
      { local: here, remote },
      new AbortController().signal
    )
  }

  it('keeps the long-context model and effort sent by an older source when only the base is listed', async () => {
    expect(await checkArrival('claude', pin, base)).toMatchObject({
      target: { modelChanged: false, options: { ...pin, permissionMode: 'ask' } }
    })
  })

  it('preserves aliases, unknown listings and custom models without pinning defaults', async () => {
    const alias = { ...base, models: [{ id: 'opus', resolvedModel: pin.model }] }
    const custom = { model: 'team/custom', effort: 'high' }
    for (const listing of [alias, { origin: 'unknown', models: [] }]) {
      expect(await checkArrival('claude', pin, listing)).toMatchObject({
        target: { options: pin, modelChanged: false }
      })
    }
    expect(await checkArrival('codex', custom, { origin: 'live', models: [] })).toMatchObject({
      target: { options: custom, modelChanged: false }
    })
    const unpinned = await checkArrival('claude', {}, base)
    expect('target' in unpinned && unpinned.target.options).toEqual({ permissionMode: 'ask' })
  })

  it('refuses a legacy target that drops or changes the model before stopping a running reply', async () => {
    const record = {
      location: { executionHostId: 'local', workspaceId: 'global-floating-terminal' },
      provider: 'claude',
      options: pin
    }
    mocks.host.mockResolvedValue({
      currentWork: async () => ({ working: () => true, activeTurnId: () => 'turn' }),
      hasChildWorkOpen: () => false,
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
    const params = {
      action: 'start' as const,
      sessionId: randomUUID(),
      from: null,
      to: randomUUID(),
      sourceLabel: 'A',
      targetLabel: 'B'
    }
    for (const reply of [
      { modelChanged: true, options: pin },
      { modelChanged: false },
      { modelChanged: false, options: { model: 'sonnet' } }
    ]) {
      mocks.readCheck.mockResolvedValueOnce({ side: 'target', ...reply })
      const result = await startMove(
        moveContext(),
        params,
        new AbortController().signal,
        async () => {
          throw new Error('reply must keep running')
        }
      )
      expect(result).toEqual({ state: 'failed', reason: 'needs-update' })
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
})

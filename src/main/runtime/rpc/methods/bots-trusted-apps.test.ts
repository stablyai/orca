import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { isOrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import type { Bot } from '#shared/bot-types'
import { BOT_HOME_PRESET_RECEIPT_FILE, BOT_HOME_SYSTEM_FILE } from '#shared/bots/bot-trusted-app'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '#shared/project/groups/project-group-types'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { BotController } from '../../../bots/core/bot-controller'
import { botHomeFolder, localBotHomeFilesystem } from '../../../bots/workspaces/bot-home'
import { TrustedBotAppStore, trustedBotAppsFile } from '../../../bots/bot-trusted-app-store'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { DESKTOP_RPC_CALLER, LOCAL_CLI_RPC_CALLER } from '../callers/rpc-caller-identity'
import { RpcDispatcher } from '../dispatcher'
import { noClientBrowserPages } from '../testing/no-client-browser-pages.test-fixtures'
import type * as StructuredLineageModule from '../../orchestration/addressing/session-lineage/structured-session-lineage'
import type * as BotChatSessionModule from '../../../bots/chats/bot-chat-session'
import { BOT_CREATE_METHOD } from './bots/roster/bots-create'
import { BOT_TRUSTED_APP_METHODS } from './bots-trusted-apps'

const { mockRecords } = vi.hoisted(() => ({
  mockRecords: new Map<
    string,
    {
      sessionId: string
      location: { workspaceId: string }
      provider: string
      updatedAt: number
      conversationName?: string
      providerHandleChain: unknown[]
    }
  >()
}))

vi.mock(
  '../../orchestration/addressing/session-lineage/structured-session-lineage',
  async (orig) => {
    const actual = await orig<typeof StructuredLineageModule>()
    return {
      ...actual,
      readAgentSessionRecordStore: () => ({
        getRecord: (id: string) => mockRecords.get(id) ?? null,
        getConversation: (id: string) => mockRecords.get(id) ?? null,
        listRecords: () => [...mockRecords.values()],
        listRecordsInWorkspace: (workspaceId: string) =>
          [...mockRecords.values()].filter((entry) => entry.location.workspaceId === workspaceId)
      })
    }
  }
)

vi.mock('../../../bots/chats/bot-chat-session', async (orig) => {
  const actual = await orig<typeof BotChatSessionModule>()
  return {
    ...actual,
    runtimeBotChats: (runtime: { parts: { bots: { records: BotController } } }) => ({
      ensure: async (botId: string) => {
        const bot = runtime.parts.bots.records.list().find((entry) => entry.id === botId)
        if (!bot) {
          throw new Error('bot_not_found')
        }
        if (bot.chatSessionId && mockRecords.has(bot.chatSessionId)) {
          return bot.chatSessionId
        }
        const sessionId = `11111111-1111-4111-8111-${bot.id
          .replace(/[^a-f0-9]/gi, '')
          .slice(0, 12)
          .padEnd(12, '0')}`
        mockRecords.set(sessionId, {
          sessionId,
          location: { workspaceId: folderWorkspaceKey(bot.folderWorkspaceId) },
          provider: bot.agent,
          updatedAt: 1_700_000_000_000,
          conversationName: 'Home',
          providerHandleChain: []
        })
        await runtime.parts.bots.records.setHome(bot.id, 'owner', { sessionId, agent: bot.agent })
        return sessionId
      },
      sendToChat: async () => ({ sessionId: 'noop', fingerprint: 'noop' })
    })
  }
})

const tempDirs: string[] = []
const openDbs: OrchestrationDb[] = []

function parseObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Expected object, got ${typeof value}`)
  }
  return Object.fromEntries(Object.entries(value))
}

function expectString(value: unknown): string {
  if (typeof value !== 'string') {
    throw new Error(`Expected string, got ${typeof value}`)
  }
  return value
}

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function makeValidSquarePng(size: number): Buffer {
  const crcTable = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    crcTable[n] = c >>> 0
  }
  const crc32 = (buf: Buffer): number => {
    let c = 0xffffffff
    for (const byte of buf) {
      c = crcTable[(c ^ byte) & 0xff]! ^ (c >>> 8)
    }
    return (c ^ 0xffffffff) >>> 0
  }
  const chunk = (type: string, data: Buffer): Buffer => {
    const typeBuf = Buffer.from(type, 'ascii')
    const lenBuf = Buffer.alloc(4)
    lenBuf.writeUInt32BE(data.byteLength, 0)
    const crcBuf = Buffer.alloc(4)
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0)
    return Buffer.concat([lenBuf, typeBuf, data, crcBuf])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0)
  ihdr.writeUInt32BE(size, 4)
  ihdr[8] = 8
  ihdr[9] = 2
  const idat = deflateSync(Buffer.alloc(size * (1 + size * 3)))
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0))
  ])
}

async function createPresetDir(root: string): Promise<string> {
  const dir = join(root, 'preset')
  await mkdir(join(dir, 'workers'), { recursive: true })
  await writeFile(
    join(dir, 'manifest.json'),
    JSON.stringify({
      schemaVersion: 1,
      presetId: 'acme.assistant',
      version: '1.0.0',
      displayName: 'Acme Project Bot',
      enabledByDefault: false,
      avatar: 'avatar.png',
      soul: 'SOUL.md',
      system: 'SYSTEM.md',
      workers: {
        planner: {
          file: 'workers/planner.md',
          scope: 'input-and-output',
          skills: ['acme-plan']
        }
      }
    })
  )
  await writeFile(join(dir, 'SOUL.md'), '# Acme Project Bot\n\nProject coordinator soul.\n')
  await writeFile(join(dir, 'SYSTEM.md'), '# System Rules\n\nMaintain project boundaries.\n')
  await writeFile(join(dir, 'workers', 'planner.md'), '# Planner Worker\n\nRead approved inputs.\n')
  await writeFile(join(dir, 'avatar.png'), makeValidSquarePng(256))
  return dir
}

async function makeRpcFixture() {
  const root = await makeTempDir('orca-trusted-rpc-')
  const botsRoot = join(root, 'bots')
  const db = new OrchestrationDb(':memory:')
  openDbs.push(db)
  let bots: Bot[] = []
  let groups: ProjectGroup[] = []
  let workspaces: FolderWorkspace[] = []
  let nextId = 1
  const store = {
    getBots: () => bots,
    getBotsIncludingPending: () => bots,
    saveBot: (...saved: Bot[]) => {
      const byId = new Map(saved.map((entry) => [entry.id, entry]))
      bots = bots.map((entry) => byId.get(entry.id) ?? entry)
      for (const entry of saved) {
        if (!bots.some((existing) => existing.id === entry.id)) {
          bots.push(entry)
        }
      }
    },
    removeBot: (target: Pick<Bot, 'id' | 'hostId'>) => {
      bots = bots.filter((entry) => entry.id !== target.id || entry.hostId !== target.hostId)
      return true
    },
    getProjectGroups: () => groups,
    createProjectGroup: (input: { name: string; parentPath: string }): ProjectGroup => {
      const created: ProjectGroup = {
        id: `pg-${nextId++}`,
        name: input.name,
        parentPath: input.parentPath,
        parentGroupId: null,
        createdFrom: 'manual',
        tabOrder: 0,
        isCollapsed: false,
        color: null,
        createdAt: 1_700_000_000_000,
        updatedAt: 1_700_000_000_000
      }
      groups.push(created)
      return created
    },
    getFolderWorkspaces: () => workspaces,
    updateFolderWorkspace: (id: string, updates: Partial<FolderWorkspace>) => {
      workspaces = workspaces.map((entry) => (entry.id === id ? { ...entry, ...updates } : entry))
    },
    flushPendingOrThrowAsync: async () => {},
    getSettings: () => ({ botsEnabled: true })
  }
  const controller = new BotController({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double implements the RuntimeStore subset BotController calls
    getStore: () => store as never,
    notifyBotsWritten: () => {},
    createFolderWorkspace: async (input): Promise<FolderWorkspace> => {
      const created: FolderWorkspace = {
        id: `fw-${nextId++}`,
        name: input.name,
        folderPath: input.folderPath,
        projectGroupId: input.projectGroupId,
        linkedTask: null,
        comment: '',
        isArchived: false,
        isUnread: false,
        isPinned: false,
        sortOrder: 0,
        lastActivityAt: 1_700_000_000_000,
        createdAt: 1_700_000_000_000,
        updatedAt: 1_700_000_000_000
      }
      workspaces.push(created)
      return created
    },
    deleteFolderWorkspace: async () => {},
    deleteBotAutomations: async () => {},
    botsRoot: () => botsRoot,
    slackIconsRoot: () => join(root, 'slack-icons'),
    shareRolesFile: () => join(root, 'share-roles.json'),
    filesystem: localBotHomeFilesystem
  })
  const trustedApps = new TrustedBotAppStore(() => trustedBotAppsFile(root))
  const runtime = {
    getRuntimeId: () => 'test-runtime',
    parts: {
      browser: noClientBrowserPages,
      host: { getRuntimeId: () => 'test-runtime' },
      bots: {
        records: controller,
        trustedApps,
        lookAround: { botOfLook: () => null, botOfTidyUp: () => null, isBackgroundRun: () => false }
      },
      orchestration: { getOrchestrationDb: () => db },
      chatHost: { ensureStructuredAgentSessionHost: async () => {} },
      events: { notifyMcpServersChanged: () => {} }
    }
  }
  const dispatcher = new RpcDispatcher({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double implements the OrcaRuntime parts exercised by bot trusted-app RPC methods
    runtime: runtime as never,
    methods: [BOT_CREATE_METHOD, ...BOT_TRUSTED_APP_METHODS]
  })
  return { root, botsRoot, db, controller, dispatcher }
}

afterEach(async () => {
  mockRecords.clear()
  while (openDbs.length > 0) {
    openDbs.pop()!.close()
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true })
  }
})

describe('bots.trustedApps RPC security and end-to-end mapping', () => {
  it('keeps bots.create owner-only and rejects unauthorized ensureBot or agent-session enrollment', async () => {
    const { dispatcher, controller } = await makeRpcFixture()

    // Ordinary local-cli bots.create is still refused (existing --offer baseline preserved).
    const createRes = await dispatcher.dispatch(
      { id: '1', authToken: 'local', method: 'bots.create', params: { name: 'Sneaky' } },
      { caller: LOCAL_CLI_RPC_CALLER }
    )
    expect(createRes.ok).toBe(false)
    if (!createRes.ok) {
      expect(createRes.error.message).toContain('--offer')
    }

    // Unregistered app cannot ensure a bot.
    const ensureUnreg = await dispatcher.dispatch(
      {
        id: '2',
        authToken: 'local',
        method: 'bots.trustedApps.ensureBot',
        params: {
          appId: 'acme.studio',
          appToken: `orca_app_${'a'.repeat(64)}`,
          externalKey: 'acme:proj-1'
        }
      },
      { caller: LOCAL_CLI_RPC_CALLER }
    )
    expect(ensureUnreg.ok).toBe(false)
    if (!ensureUnreg.ok) {
      expect(ensureUnreg.error.code).toBe('trusted_app_not_registered')
    }

    // In-chat agent session cannot enroll a trusted app.
    const enrollFromAgent = await dispatcher.dispatch(
      {
        id: '3',
        authToken: 'local',
        method: 'bots.trustedApps.register',
        params: {
          appId: 'acme.studio',
          displayName: 'Acme Studio',
          callerSessionId: '22222222-2222-4222-8222-222222222222'
        }
      },
      { caller: LOCAL_CLI_RPC_CALLER }
    )
    expect(enrollFromAgent.ok).toBe(false)
    if (!enrollFromAgent.ok) {
      expect(enrollFromAgent.error.code).toBe('trusted_app_agent_caller_forbidden')
    }
    // Teammate scope is refused trusted-app administration and ensure.
    const teammateRes = await dispatcher.dispatch(
      {
        id: '4',
        authToken: 'local',
        method: 'bots.trustedApps.ensureBot',
        params: {
          appId: 'acme.studio',
          appToken: `orca_app_${'a'.repeat(64)}`,
          externalKey: 'acme:proj-1'
        }
      },
      { callerScope: { kind: 'bot-share', botId: 'bot-other', accountId: 'teammate-1' } }
    )
    expect(teammateRes.ok).toBe(false)
    if (!teammateRes.ok) {
      expect(teammateRes.error.code).toBe('forbidden')
    }
    expect(controller.list()).toHaveLength(0)
  })

  it('supports two-step CLI trust enrollment, verified preset ensure, no-overwrite re-ensure, and shared chat/worker mapping', async () => {
    const { root, botsRoot, db, dispatcher, controller } = await makeRpcFixture()
    const presetDir = await createPresetDir(root)

    // Step 1: CLI trust without confirmation fingerprint asks for confirmation.
    const step1 = await dispatcher.dispatch(
      {
        id: '10',
        authToken: 'local',
        method: 'bots.trustedApps.register',
        params: {
          appId: 'acme.studio',
          displayName: 'Acme Studio',
          allowedNamespaces: ['acme:'],
          allowedPresetIds: ['acme.assistant']
        }
      },
      { caller: LOCAL_CLI_RPC_CALLER }
    )
    expect(step1.ok).toBe(true)
    if (!step1.ok) {
      throw new Error(JSON.stringify(step1))
    }
    const approval = parseObject(step1.result)
    expect(approval.status).toBe('approval_required')
    const confirmationFingerprint = expectString(approval.confirmationFingerprint)

    // Step 2: Confirm with fingerprint mints appToken.
    const step2 = await dispatcher.dispatch(
      {
        id: '11',
        authToken: 'local',
        method: 'bots.trustedApps.register',
        params: {
          appId: 'acme.studio',
          displayName: 'Acme Studio',
          allowedNamespaces: ['acme:'],
          allowedPresetIds: ['acme.assistant'],
          approvalFingerprint: confirmationFingerprint
        }
      },
      { caller: LOCAL_CLI_RPC_CALLER }
    )
    expect(step2.ok).toBe(true)
    if (!step2.ok) {
      throw new Error(JSON.stringify(step2))
    }
    const registered = parseObject(step2.result)
    expect(registered.status).toBe('registered')
    const appToken = expectString(registered.appToken)
    expect(appToken).toMatch(/^orca_app_[0-9a-f]{64}$/)

    // Desktop owner caller can also register directly without CLI confirmation fingerprint.
    const desktopReg = await dispatcher.dispatch(
      {
        id: '12',
        authToken: 'local',
        method: 'bots.trustedApps.register',
        params: {
          appId: 'desktop.partner',
          displayName: 'Desktop Partner'
        }
      },
      { caller: DESKTOP_RPC_CALLER }
    )
    expect(desktopReg.ok).toBe(true)
    if (desktopReg.ok) {
      expect(parseObject(desktopReg.result).status).toBe('registered')
    }

    // Corrupted preset is rejected before any bot is created.
    const badPresetDir = join(root, 'corrupt-preset')
    await mkdir(badPresetDir, { recursive: true })
    await writeFile(join(badPresetDir, 'manifest.json'), '{bad json')
    const badEnsure = await dispatcher.dispatch(
      {
        id: '13',
        authToken: 'local',
        method: 'bots.trustedApps.ensureBot',
        params: {
          appId: 'acme.studio',
          appToken,
          externalKey: 'acme:proj-bad',
          presetPath: badPresetDir
        }
      },
      { caller: LOCAL_CLI_RPC_CALLER }
    )
    expect(badEnsure.ok).toBe(false)
    if (!badEnsure.ok) {
      expect(badEnsure.error.code).toBe('bot_preset_invalid')
    }
    expect(controller.list()).toHaveLength(0)

    // First valid ensure creates dedicated bot, loads preset, ensures Home Chat, and returns structured receipt.
    const ensure1 = await dispatcher.dispatch(
      {
        id: '14',
        authToken: 'local',
        method: 'bots.trustedApps.ensureBot',
        params: {
          appId: 'acme.studio',
          appToken,
          externalKey: 'acme:proj-42',
          projectId: 'proj-42',
          projectName: 'Project 42',
          presetPath: presetDir
        }
      },
      { caller: LOCAL_CLI_RPC_CALLER }
    )
    expect(ensure1, JSON.stringify(ensure1)).toMatchObject({ ok: true })
    if (!ensure1.ok) {
      throw new Error(JSON.stringify(ensure1))
    }
    const r1 = parseObject(ensure1.result)
    const r1Bot = parseObject(r1.bot)
    const r1BotId = expectString(r1Bot.id)
    const r1SessionMapping = parseObject(r1.sessionMapping)
    const r1HomeChatSessionId = expectString(r1SessionMapping.homeChatSessionId)
    expect(r1.created).toBe(true)
    expect(r1.bound).toBe(true)
    expect(r1Bot.name).toBe('Acme Project Bot')
    expect(r1SessionMapping.homeChatAddress).toBe(`orca_session_id:${r1HomeChatSessionId}`)
    expect(r1.loaded).toMatchObject({
      presetId: 'acme.assistant',
      version: '1.0.0',
      status: 'applied'
    })

    // User edits SOUL.md; repeated ensure must preserve user edits and return same bot.
    const botRecord = controller.list()[0]!
    const homeDir = botHomeFolder(botRecord, botsRoot)
    await writeFile(join(homeDir, 'SOUL.md'), '# Edited by owner\n')
    const ensure2 = await dispatcher.dispatch(
      {
        id: '15',
        authToken: 'local',
        method: 'bots.trustedApps.ensureBot',
        params: {
          appId: 'acme.studio',
          appToken,
          externalKey: 'acme:proj-42',
          presetPath: presetDir
        }
      },
      { caller: LOCAL_CLI_RPC_CALLER }
    )
    expect(ensure2.ok).toBe(true)
    if (!ensure2.ok) {
      throw new Error(JSON.stringify(ensure2))
    }
    const r2 = parseObject(ensure2.result)
    expect(r2.created).toBe(false)
    expect(parseObject(r2.bot).id).toBe(r1BotId)
    expect(parseObject(r2.loaded).status).toBe('preserved')
    expect(await readFile(join(homeDir, 'SOUL.md'), 'utf8')).toBe('# Edited by owner\n')
    expect(await readFile(join(homeDir, BOT_HOME_SYSTEM_FILE), 'utf8')).toContain(
      'Maintain project boundaries.'
    )
    expect(await readFile(join(homeDir, BOT_HOME_PRESET_RECEIPT_FILE), 'utf8')).toContain(
      'acme.assistant'
    )

    // Seed an orchestration worker started by the bot's Home Chat and verify inspectBinding surfaces it.
    const homeSession = r1HomeChatSessionId
    expect(isOrcaSessionId(homeSession)).toBe(true)
    const run = db.runs.createRun({
      objective: 'Plan project work',
      coordinatorHandle: `orca_session_id:${homeSession}`,
      coordinatorPaneKey: null
    })
    const task = db.tasks.createTask({ runId: run.id, spec: 'Run planner worker' })
    const dispatch = db.dispatches.createDispatchContext({
      taskId: task.id,
      assigneeHandle: 'worker-planner-1',
      creator: {
        kind: 'terminal',
        handle: `orca_session_id:${homeSession}`,
        ...(isOrcaSessionId(homeSession) ? { orcaSessionId: homeSession } : {})
      },
      maxDepth: 4
    })

    const inspect = await dispatcher.dispatch(
      {
        id: '16',
        authToken: 'local',
        method: 'bots.trustedApps.inspectBinding',
        params: { appId: 'acme.studio', externalKey: 'acme:proj-42' }
      },
      { caller: LOCAL_CLI_RPC_CALLER }
    )
    expect(inspect.ok).toBe(true)
    if (!inspect.ok) {
      throw new Error(JSON.stringify(inspect))
    }
    const inspected = parseObject(inspect.result)
    const inspectedMapping = parseObject(inspected.sessionMapping)
    expect(inspected.bound).toBe(true)
    expect(parseObject(inspected.bot).id).toBe(r1BotId)
    expect(inspectedMapping.homeChatSessionId).toBe(r1HomeChatSessionId)
    expect(inspectedMapping.workers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          dispatchId: dispatch.id,
          taskId: task.id,
          runId: run.id,
          chatId: r1HomeChatSessionId
        })
      ])
    )

    // Unbound key returns bound: false.
    const unbound = await dispatcher.dispatch(
      {
        id: '17',
        authToken: 'local',
        method: 'bots.trustedApps.inspectBinding',
        params: { appId: 'acme.studio', externalKey: 'acme:does-not-exist' }
      },
      { caller: LOCAL_CLI_RPC_CALLER }
    )
    expect(unbound.ok).toBe(true)
    if (unbound.ok) {
      expect(unbound.result).toEqual({
        bound: false,
        binding: null,
        bot: null,
        sessionMapping: null,
        loaded: null
      })
    }

    // List bindings returns our bound project bot.
    const listed = await dispatcher.dispatch(
      {
        id: '18',
        authToken: 'local',
        method: 'bots.trustedApps.listBindings',
        params: { appId: 'acme.studio' }
      },
      { caller: LOCAL_CLI_RPC_CALLER }
    )
    expect(listed.ok).toBe(true)
    if (listed.ok) {
      const listedResult = parseObject(listed.result)
      expect(Array.isArray(listedResult.bindings)).toBe(true)
      const bindings = Array.isArray(listedResult.bindings) ? listedResult.bindings : []
      expect(bindings).toHaveLength(1)
      expect(parseObject(parseObject(bindings[0]).bot).id).toBe(r1BotId)
    }
  })
})

import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../shared/bot-types'
import { OWNER_ACTS_FOR, type BotRequestAsker } from '../../../../shared/bots/access/bot-acts-for'
import { BotChats } from '../../../../shared/rpc-contract/bots-params'
import {
  AttachmentReadParams,
  AttachmentUploadStartParams
} from '../../../../shared/rpc-contract/structured-agent-session/agent-session-attachment-params'
import {
  HistoryParams,
  RespondParams
} from '../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-params'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import {
  getStructuredAgentSessionHost,
  setStructuredAgentSessionHost
} from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { OrcaRuntimeService } from '../../orca-runtime'
import type { BotShareCallerScope } from '../callers/rpc-caller-scope'
import {
  BOT_SHARE_SCOPED_METHODS,
  SHARE_BY_ATTACHMENT,
  SHARE_BY_BOT,
  SHARE_BY_BOT_FOLDER,
  SHARE_BY_ENVELOPE_SESSION,
  SHARE_BY_SESSION
} from '../../../../shared/bots/sharing/bot-share-rpc-methods'
import { FileDirRead, FileTreePath } from '../../../../shared/rpc-contract/filesystem/files-params'
import { confinedFolderRead, confinedFolderWatch } from '../methods/files/files-bot-folder-read'
import { FileOpen } from '../../../../shared/rpc-contract/filesystem/files-target-params'
import {
  BotSlackBot,
  BotSlackSetUp
} from '../../../../shared/rpc-contract/bots-connector-setup-params'
import { botShareMethodNames } from '../methods/rpc-method-share'
import { defineMethod } from '../core'
import { AgentSessionAttachmentStore } from '../../../native-chat/agent-session-attachments/agent-session-attachment-store'
import { setAgentSessionAttachmentStore } from '../../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { RpcDispatcher } from '../dispatcher'
import { loadAllRpcMethods } from '../methods/rpc-method-registry'
import { STRUCTURED_AGENT_SESSION_OPTIONS_READ_METHODS } from '../methods/structured-sessions/catalog/structured-agent-session-options-read'
import { STRUCTURED_AGENT_SESSION_PROMPT_RESPONSE_METHODS } from '../methods/structured-sessions/conversation/structured-agent-session-prompt-response'
import { BOT_METHODS } from '../methods/bots'
import { STATUS_METHODS } from '../methods/host-management/status'
import { STRUCTURED_AGENT_SESSION_STATUS_METHODS } from '../methods/structured-sessions/subscriptions/structured-agent-session-status-stream'
import { STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY } from '../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { makeTestBot } from '../../../bots/core/bot.test-fixture'
import { BOT_ITEMS_METHODS } from '../methods/bots/items/bots-items'
import { BOT_ITEMS_OWNER_METHODS } from '../methods/bots/items/owner-methods'

const ALL_RPC_METHODS = await loadAllRpcMethods()

const SHARED = { id: 'bot-shared', folderWorkspaceId: 'home-shared' }
const OTHER = { id: 'bot-other', folderWorkspaceId: 'home-other' }
const SCOPE: BotShareCallerScope = { kind: 'bot-share', botId: SHARED.id, accountId: 'acct-alice' }
const alice: BotRequestAsker = {
  kind: 'person',
  source: 'orca',
  userId: 'acct-alice',
  workspaceId: null,
  role: 'member'
}
const bob: BotRequestAsker = { ...alice, userId: 'acct-bob' }
const linked = (source: 'slack' | 'github'): BotRequestAsker => ({
  ...alice,
  source,
  userId: 'U-alice',
  viaAccount: 'acct-alice'
})

const chat = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const ids = {
  alicesChat: chat(1),
  alicesSlackChat: chat(2),
  alicesGitHubThread: chat(3),
  ownersChat: chat(4),
  mixedChat: chat(5),
  bobsChat: chat(6),
  unrecordedChat: chat(7),
  alicesOtherBotChat: chat(8),
  deletedChat: chat(9)
}
const SESSIONS: { id: string; bot: typeof SHARED; actsFor: BotRequestAsker[] | null }[] = [
  { id: ids.alicesChat, bot: SHARED, actsFor: [alice] },
  { id: ids.alicesSlackChat, bot: SHARED, actsFor: [linked('slack')] },
  { id: ids.alicesGitHubThread, bot: SHARED, actsFor: [linked('github')] },
  { id: ids.ownersChat, bot: SHARED, actsFor: [...OWNER_ACTS_FOR] },
  { id: ids.mixedChat, bot: SHARED, actsFor: [alice, bob] },
  { id: ids.bobsChat, bot: SHARED, actsFor: [bob] },
  { id: ids.unrecordedChat, bot: SHARED, actsFor: null },
  { id: ids.alicesOtherBotChat, bot: OTHER, actsFor: [alice] }
]

const envelope = (sessionId: string) => ({
  sessionId,
  clientOperationId: 'op-1',
  expectedRuntimeFence: 1,
  payloadFingerprint: 'a'.repeat(64)
})

let directory: string
let db: OrchestrationDb
let dispatcher: RpcDispatcher
let runtime: OrcaRuntimeService
let homes: { shared: string; other: string }

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'bot-share-admission-'))
  db = new OrchestrationDb(join(directory, 'orchestration.db'))
  runtime = new OrcaRuntimeService()
  Object.assign(runtime.parts.orchestration, {
    getOrchestrationDb: () => db,
    getExistingOrchestrationDb: () => db
  })
  // The guard opens the chat host first; this one is already installed below.
  vi.spyOn(runtime.parts.chatHost, 'ensureStructuredAgentSessionHost').mockRejectedValue(
    new Error('installed')
  )
  const linkedBot = (bot: typeof SHARED): Bot =>
    makeTestBot({
      ...bot,
      slack: { appId: 'A-SECRET', teamId: 'T-SECRET', ownerUserId: 'U-OWNER' },
      chatSessionId: ids.ownersChat,
      // Alice's share row: the name a teammate's actions are recorded by.
      ...(bot.id === SHARED.id
        ? {
            shares: [
              {
                kind: 'account' as const,
                shareId: 'share-alice',
                accountId: SCOPE.accountId,
                name: 'Alice',
                email: 'alice@example.com',
                addedAt: 1,
                acceptedAt: 2
              }
            ]
          }
        : {})
    })
  vi.spyOn(runtime.parts.chats, 'restoreStructuredAgentSessionTabs').mockResolvedValue(undefined)
  vi.spyOn(runtime.parts.bots.records, 'list').mockReturnValue([SHARED, OTHER].map(linkedBot))
  // The shared bot's home, a file outside it, and a symlink in the home that points out.
  homes = { shared: join(directory, 'home-shared'), other: join(directory, 'home-other') }
  mkdirSync(join(homes.shared, 'notes'), { recursive: true })
  writeFileSync(join(homes.shared, 'notes', 'a.md'), 'a')
  mkdirSync(homes.other)
  writeFileSync(join(homes.other, 'secret.md'), 'secret')
  symlinkSync(homes.other, join(homes.shared, 'escape'), 'junction')
  const homeOf = new Map<string, string>([
    [folderWorkspaceKey(SHARED.folderWorkspaceId), homes.shared],
    [folderWorkspaceKey(OTHER.folderWorkspaceId), homes.other]
  ])
  vi.spyOn(runtime.parts.commands, 'resolveRuntimeFileTarget').mockImplementation(
    async (selector) => {
      const path = homeOf.get(selector.replace(/^id:/, ''))
      if (!path) {
        throw new Error('selector_not_found')
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the guard reads only the folder's path and host.
      return { worktree: { path }, executionHostId: 'local' } as Awaited<
        ReturnType<OrcaRuntimeService['parts']['commands']['resolveRuntimeFileTarget']>
      >
    }
  )
  // What the owner's roster holds: where each bot is linked and what its SOUL.md says.
  vi.spyOn(runtime.parts.bots.records, 'roster').mockResolvedValue(
    [SHARED, OTHER].map((bot) => ({
      id: bot.id,
      name: bot.id,
      agent: 'claude',
      paused: false,
      specialty: 'SECRET specialty',
      linked: ['Slack workspace T-SECRET']
    }))
  )
  const workspaceOf = new Map<string, string>()
  for (const { id, bot, actsFor } of SESSIONS) {
    workspaceOf.set(id, folderWorkspaceKey(bot.folderWorkspaceId))
    if (actsFor) {
      db.botConversationActsFor.recordBotConversationActsFor(id, { actsFor })
    }
  }
  setStructuredAgentSessionHost(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the guard reads only records' workspaces and the lineage list.
    {
      deps: {
        store: {
          listConversations: () => [],
          getConversation: (id: string) =>
            workspaceOf.has(id) ? { location: { workspaceId: workspaceOf.get(id) } } : null
        }
      },
      // Every chat on the host, as the owner's own stream carries them.
      subscribeStatus: ({ emit }: { emit: (event: unknown) => void }) => {
        const summary = (sessionId: string) => ({ sessionId, agent: 'claude' })
        // Removal tombstones replay ahead of a reconnecting reader's snapshot: closed chats still on
        // record, and one deleted while the reader was away.
        emit({ type: 'removed', sessionIds: [ids.deletedChat, ...SESSIONS.map(({ id }) => id)] })
        emit({
          type: 'snapshot',
          sessions: SESSIONS.map(({ id }) => summary(id)),
          conversationNames: SESSIONS.map(({ id }) => ({ sessionId: id, conversationName: id })),
          namingActiveSessionIds: SESSIONS.map(({ id }) => id)
        })
        for (const { id } of SESSIONS) {
          emit({ type: 'status', session: summary(id) })
        }
        // Out of scope with its record kept, a chat this stream was sent still leaves it.
        workspaceOf.set(ids.alicesChat, folderWorkspaceKey(OTHER.folderWorkspaceId))
        emit({ type: 'removed', sessionIds: SESSIONS.map(({ id }) => id) })
        return () => {}
      }
    } as unknown as StructuredAgentSessionHost
  )
  // Real names and param schemas, handlers that only say they ran: the guard runs before them.
  const ran = () => ({ ran: true })
  dispatcher = new RpcDispatcher({
    runtime,
    methods: [
      defineMethod({
        name: 'agentSession.history',
        permission: 'workspace',
        share: SHARE_BY_SESSION,
        callers: { phone: 'refused', teammate: 'refused' },
        params: HistoryParams,
        handler: ran
      }),
      defineMethod({
        name: 'agentSession.respondToApproval',
        permission: 'workspace',
        share: SHARE_BY_ENVELOPE_SESSION,
        callers: { phone: 'refused', teammate: 'refused' },
        params: RespondParams,
        handler: ran
      }),
      defineMethod({
        name: 'bots.chats',
        permission: 'workspace',
        share: SHARE_BY_BOT,
        callers: { phone: 'refused', teammate: 'refused' },
        params: BotChats,
        handler: ran
      }),
      defineMethod({
        name: 'agentSessionAttachment.uploadStart',
        permission: 'workspace',
        share: SHARE_BY_SESSION,
        callers: { phone: 'refused', teammate: 'refused' },
        params: AttachmentUploadStartParams,
        handler: ran
      }),
      defineMethod({
        name: 'agentSessionAttachment.read',
        permission: 'workspace',
        share: SHARE_BY_ATTACHMENT,
        callers: { phone: 'refused', teammate: 'refused' },
        params: AttachmentReadParams,
        handler: ran
      }),
      defineMethod({
        name: 'files.readDir',
        permission: 'workspace',
        share: SHARE_BY_BOT_FOLDER,
        callers: { phone: 'refused', teammate: 'refused' },
        params: FileDirRead,
        // Answers with the params it ran with, as the read would use them.
        handler: (params) => params
      }),
      defineMethod({
        name: 'files.stat',
        permission: 'workspace',
        share: SHARE_BY_BOT_FOLDER,
        callers: { phone: 'refused', teammate: 'refused' },
        params: FileTreePath,
        // A part of the path swapped for a symlink out while the read runs.
        handler: confinedFolderRead(async () => {
          renameSync(join(homes.shared, 'notes'), join(homes.shared, 'notes-moved'))
          symlinkSync(homes.other, join(homes.shared, 'notes'), 'junction')
          return { ran: true }
        })
      }),
      defineMethod({
        name: 'files.read',
        permission: 'workspace',
        share: SHARE_BY_BOT_FOLDER,
        callers: { phone: 'refused', teammate: 'refused' },
        params: FileOpen,
        handler: ran
      }),
      defineMethod({
        name: 'bots.slack.state',
        permission: 'accounts-admin',
        share: SHARE_BY_BOT,
        callers: { phone: 'refused', teammate: 'refused' },
        params: BotSlackBot,
        handler: ran
      }),
      defineMethod({
        name: 'bots.slack.setUpApp',
        permission: 'accounts-admin',
        share: 'not-shared',
        callers: { phone: 'refused', teammate: 'refused' },
        params: BotSlackSetUp,
        handler: ran
      }),
      defineMethod({
        name: 'bots.chats.seen',
        permission: 'workspace',
        share: 'not-shared',
        callers: { phone: 'refused', teammate: 'refused' },
        params: null,
        handler: ran
      }),
      ...BOT_METHODS.filter((method) => method.name === 'bots.roster'),
      ...BOT_ITEMS_OWNER_METHODS,
      ...BOT_ITEMS_METHODS.filter((method) => method.name === 'bots.items.owner.reassign'),
      ...BOT_METHODS.filter((method) => method.name === 'bots.list'),
      // Their real share decisions: every call below is refused before its handler.
      ...STRUCTURED_AGENT_SESSION_OPTIONS_READ_METHODS.filter((method) =>
        MODEL_PICKER_METHODS.has(method.name)
      ),
      ...STRUCTURED_AGENT_SESSION_PROMPT_RESPONSE_METHODS.filter((method) =>
        MODEL_PICKER_METHODS.has(method.name)
      ),
      ...STRUCTURED_AGENT_SESSION_STATUS_METHODS,
      ...STATUS_METHODS
    ]
  })
})

afterEach(() => {
  setAgentSessionAttachmentStore(null)
  setStructuredAgentSessionHost(null)
  db.close()
  rmSync(directory, { recursive: true, force: true })
})

const MODEL_PICKER_METHODS = new Set([
  'agentSession.modelCatalog',
  'agentSession.options',
  'agentSession.setOption'
])

async function call(method: string, params: unknown) {
  return await dispatcher.dispatch(
    { id: 'r1', authToken: '', method, params },
    { callerScope: SCOPE, pairedDeviceId: 'share-device', clientKind: 'runtime' }
  )
}

const Session = z.object({ sessionId: z.string(), noTerminalCopy: z.boolean().optional() })
const StatusEvent = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('snapshot'),
    sessions: z.array(Session),
    conversationNames: z.array(Session),
    namingActiveSessionIds: z.array(z.string())
  }),
  z.object({ type: z.literal('status'), session: Session }),
  z.object({ type: z.literal('removed'), sessionIds: z.array(z.string()) })
])

/** `marked` also notes the chats no terminal may copy. */
async function streamStatus(marked = false, signal?: AbortSignal): Promise<string[]> {
  const streamed: string[] = []
  await dispatcher.dispatchStreamingObjects(
    { id: 'r1', authToken: '', method: 'agentSession.subscribeStatus', params: undefined },
    (response) => {
      if (response.ok && response.streaming) {
        const event = StatusEvent.parse(response.result)
        streamed.push(
          ...(event.type === 'snapshot'
            ? [
                ...event.sessions.map((session) => `snapshot:${session.sessionId}`),
                ...event.conversationNames.map((note) => `name:${note.sessionId}`),
                ...event.namingActiveSessionIds.map((sessionId) => `naming:${sessionId}`)
              ]
            : event.type === 'status'
              ? [
                  `status:${event.session.sessionId}${marked && event.session.noTerminalCopy ? ' no-copy' : ''}`
                ]
              : event.sessionIds.map((sessionId) => `removed:${sessionId}`))
        )
      }
    },
    {
      callerScope: SCOPE,
      pairedDeviceId: 'share-device',
      clientKind: 'runtime',
      clientCapabilities: [STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY],
      connectionId: 'share-connection',
      ...(signal ? { signal } : {})
    }
  )
  return streamed
}

const errorCode = (response: Awaited<ReturnType<typeof call>>) =>
  response.ok ? null : response.error.code

describe('the share guard', () => {
  // A trusted teammate reaches every chat of the shared agent, whoever it is for; never another agent's.
  it('admits reads and actions in every chat of the shared agent, and none of another agent', async () => {
    const history = (sessionId: string) =>
      call('agentSession.history', { sessionId, direction: 'tail' })
    const approve = (sessionId: string) =>
      call('agentSession.respondToApproval', {
        envelope: envelope(sessionId),
        itemId: 'item-1',
        expectedRevision: 1,
        optionId: 'allow'
      })
    for (const reached of [
      ids.alicesChat,
      ids.alicesSlackChat,
      ids.alicesGitHubThread,
      ids.ownersChat,
      ids.mixedChat,
      ids.bobsChat,
      ids.unrecordedChat
    ]) {
      expect(errorCode(await history(reached))).toBeNull()
      expect(errorCode(await approve(reached))).toBeNull()
    }
    expect(errorCode(await history(ids.alicesOtherBotChat))).toBe('not_found')
    expect(errorCode(await approve(ids.alicesOtherBotChat))).toBe('not_found')
  })

  it('reads and sets the model only on a chat of the shared agent, never the host’s catalog without one', async () => {
    expect(errorCode(await call('agentSession.modelCatalog', { agent: 'claude' }))).toBe(
      'not_found'
    )
    for (const refused of [ids.alicesOtherBotChat]) {
      expect(
        errorCode(await call('agentSession.modelCatalog', { agent: 'claude', sessionId: refused }))
      ).toBe('not_found')
      expect(errorCode(await call('agentSession.options', { sessionId: refused }))).toBe(
        'not_found'
      )
      expect(
        errorCode(
          await call('agentSession.setOption', {
            envelope: envelope(refused),
            key: 'model',
            value: 'opus'
          })
        )
      ).toBe('not_found')
    }
  })

  it('reads only inside the shared bot’s home folder, never through .. or a symlink out', async () => {
    // As the Files panel names it.
    const home = `id:${folderWorkspaceKey(SHARED.folderWorkspaceId)}`
    const readDir = (worktree: string, relativePath: string, followSymlinks?: boolean) =>
      call('files.readDir', {
        worktree,
        relativePath,
        ...(followSymlinks ? { followSymlinks } : {})
      })
    const read = (relativePath: string) => call('files.read', { worktree: home, relativePath })
    expect(errorCode(await readDir(home, ''))).toBeNull()
    expect(errorCode(await readDir(home, 'notes'))).toBeNull()
    expect(errorCode(await read('notes/a.md'))).toBeNull()
    for (const escape of [
      '../home-other/secret.md',
      'notes/../../home-other/secret.md',
      join(homes.other, 'secret.md'),
      join(homes.shared, 'notes', 'a.md'),
      'escape/secret.md',
      'missing.md'
    ]) {
      expect(errorCode(await read(escape))).toBe('not_found')
    }
    expect(errorCode(await readDir(home, 'escape'))).toBe('not_found')
    // The read runs with symlinks off whatever is asked or left to the host's setting, so a symlink
    // out of the folder (escape) is listed by name and never followed; its path is the resolved one.
    for (const followSymlinks of [undefined, true]) {
      const listed = await readDir(home, '', followSymlinks)
      expect(listed.ok ? listed.result : null).toMatchObject({
        relativePath: '',
        followSymlinks: false
      })
    }
    symlinkSync(join(homes.shared, 'notes'), join(homes.shared, 'inner'), 'junction')
    const viaLink = await readDir(home, 'inner')
    expect(viaLink.ok ? viaLink.result : null).toMatchObject({
      relativePath: 'notes',
      followSymlinks: false
    })
    // Another bot's home, and a spelling of a selector other than the home's own.
    expect(errorCode(await readDir(folderWorkspaceKey(OTHER.folderWorkspaceId), ''))).toBe(
      'not_found'
    )
    expect(errorCode(await readDir(`path:${homes.shared}`, ''))).toBe('not_found')
  })

  it('answers nothing for a read whose path was swapped for a symlink out while it ran', async () => {
    const home = `id:${folderWorkspaceKey(SHARED.folderWorkspaceId)}`
    expect(
      errorCode(await call('files.stat', { worktree: home, relativePath: 'notes/a.md' }))
    ).not.toBeNull()
  })

  it('ends a teammate’s watch once its folder is moved, and passes nothing after', async () => {
    const forwarded: unknown[] = []
    const watch = await confinedFolderWatch(
      { worktree: `id:${folderWorkspaceKey(SHARED.folderWorkspaceId)}` },
      { runtime, callerScope: SCOPE },
      (event) => forwarded.push(event)
    )
    watch.emit('before')
    await vi.waitFor(() => expect(forwarded).toEqual(['before']))
    renameSync(homes.shared, `${homes.shared}-moved`)
    mkdirSync(homes.shared)
    watch.emit('after')
    await vi.waitFor(() => expect(watch.signal?.aborted).toBe(true))
    expect(forwarded).toEqual(['before'])
  })

  it('reads the shared bot’s connectors only, and none of their setup', async () => {
    expect(errorCode(await call('bots.slack.state', { botId: SHARED.id }))).toBeNull()
    expect(errorCode(await call('bots.slack.state', { botId: OTHER.id }))).toBe('not_found')
    expect(errorCode(await call('bots.slack.state', {}))).not.toBeNull()
    expect(errorCode(await call('bots.slack.setUpApp', { botId: SHARED.id, teamId: 'T1' }))).toBe(
      'forbidden'
    )
  })

  it('stages an upload for any chat of the shared agent, so it can’t probe another agent’s', async () => {
    const upload = (sessionId: string) =>
      call('agentSessionAttachment.uploadStart', { sessionId, name: 'a.txt', byteLength: 1 })
    expect(errorCode(await upload(ids.alicesChat))).toBeNull()
    expect(errorCode(await upload(ids.ownersChat))).toBeNull()
    expect(errorCode(await upload(ids.alicesOtherBotChat))).toBe('not_found')
  })

  // A stored file's upload id is claimed by the chats whose messages carry it (the journal's claims).
  it('previews a stored attachment only when a chat of the shared agent claims it, right after a restart too', async () => {
    const root = join(directory, 'attachments')
    const theirs = join(root, '11111111-1111-4111-8111-111111111111', 'a.png')
    const owners = join(root, '22222222-2222-4222-8222-222222222222', 'b.png')
    const otherBots = join(root, '33333333-3333-4333-8333-333333333333', 'c.png')
    const claims = new Map([
      ['11111111-1111-4111-8111-111111111111', [ids.alicesChat]],
      ['22222222-2222-4222-8222-222222222222', [ids.ownersChat]],
      ['33333333-3333-4333-8333-333333333333', [ids.alicesOtherBotChat]]
    ])
    // As on a cold start: the store comes with the chat host, which the first call opens.
    vi.mocked(runtime.parts.chatHost.ensureStructuredAgentSessionHost).mockImplementation(
      async () => {
        setAgentSessionAttachmentStore(
          new AgentSessionAttachmentStore(root, {
            hasSession: () => true,
            claimingSessions: async (uploadId) => claims.get(uploadId) ?? []
          }),
          async () => {}
        )
        throw new Error('installed')
      }
    )
    const read = (path: string) => call('agentSessionAttachment.read', { path })
    expect(errorCode(await read(theirs))).toBeNull()
    expect(errorCode(await read(owners))).toBeNull()
    expect(errorCode(await read(otherBots))).toBe('not_found')
    expect(errorCode(await read(join(directory, 'elsewhere.png')))).toBe('not_found')
  })

  // A composer chip's thumbnail reads the file back before any message claims it.
  it('previews an unsent upload to a chat of the shared agent, and none to another agent’s', async () => {
    const store = new AgentSessionAttachmentStore(join(directory, 'attachments'), {
      hasSession: () => true,
      claimingSessions: async () => []
    })
    setAgentSessionAttachmentStore(store, async () => {})
    const stored = async (sessionId: string): Promise<string> => {
      const callerKey = 'caller'
      const { uploadId } = await store.startUpload({
        callerKey,
        sessionId,
        name: 'a.png',
        byteLength: 1
      })
      await store.appendChunk({ callerKey, uploadId, offset: 0, contentBase64: 'AA==' })
      return (await store.commitUpload({ callerKey, uploadId })).path
    }
    const read = (path: string) => call('agentSessionAttachment.read', { path })
    expect(errorCode(await read(await stored(ids.alicesChat)))).toBeNull()
    expect(errorCode(await read(await stored(ids.bobsChat)))).toBeNull()
    expect(errorCode(await read(await stored(ids.alicesOtherBotChat)))).toBe('not_found')
  })

  it('refuses a call naming another bot, and every method off the share list', async () => {
    expect(errorCode(await call('bots.chats', { botId: SHARED.id }))).toBeNull()
    expect(errorCode(await call('bots.chats', { botId: OTHER.id }))).toBe('not_found')
    expect(errorCode(await call('bots.chats', {}))).toBe('not_found')
    expect(errorCode(await call('bots.chats.seen', undefined))).toBe('forbidden')
  })

  it('streams a teammate the status and removals of every chat of the shared agent alone', async () => {
    const theirs = SESSIONS.filter((session) => session.bot === SHARED).map((session) => session.id)
    const frames = ['removed', 'snapshot', 'name', 'naming', 'status', 'removed']
    const live = frames.flatMap((kind) => theirs.map((id) => `${kind}:${id}`))
    // A replayed removal hides another bot's closed chat but still clears a deleted chat's row.
    expect(await streamStatus()).toEqual([`removed:${ids.deletedChat}`, ...live])
  })

  // Kept from the bot's days, the mark would hide an ordinary chat's copy until it next replied.
  it('sends a chat again when only the bots changed what it may do', async () => {
    const chat = SESSIONS.find((session) => session.bot === SHARED)!.id
    let botHome = true
    const host = getStructuredAgentSessionHost()!
    Object.assign(host.deps, { isBotHome: () => botHome })
    Object.assign(host, {
      subscribeStatus: ({ emit }: { emit: (event: unknown) => void }) => {
        emit({ type: 'status', session: { sessionId: chat, agent: 'claude' } })
        return () => {}
      }
    })
    const streamed = await streamStatus(true)
    expect(streamed).toEqual([`status:${chat} no-copy`])

    botHome = false
    runtime.parts.events.emitClientEvent({ type: 'botsChanged', kinds: ['items'] })
    expect(streamed).toHaveLength(1)
    runtime.parts.events.emitClientEvent({ type: 'botsChanged', kinds: ['bot'] })
    expect(streamed).toEqual([`status:${chat} no-copy`, `status:${chat}`])
  })

  it('skips progress-only worker bot notices while republishing on orchestration and bot changes until unsubscribe', async () => {
    const chat = SESSIONS.find((session) => session.bot === SHARED)!.id
    let workerChat = false
    let workerChecks = 0
    const host = getStructuredAgentSessionHost()!
    Object.assign(host.deps, {
      isBotHome: () => false,
      isWorkerChat: () => {
        workerChecks += 1
        return workerChat
      }
    })
    Object.assign(host, {
      subscribeStatus: ({ emit }: { emit: (event: unknown) => void }) => {
        emit({ type: 'status', session: { sessionId: chat, agent: 'claude' } })
        return () => {}
      }
    })
    const abort = new AbortController()
    const streamed = await streamStatus(true, abort.signal)
    expect(streamed).toEqual([`status:${chat}`])

    // Progress-only worker ticks fire botsChanged { kinds: ['workers'] } and must do zero reads.
    workerChecks = 0
    workerChat = true
    runtime.parts.events.emitClientEvent({ type: 'botsChanged', kinds: ['workers'] })
    expect(workerChecks).toBe(0)
    expect(streamed).toEqual([`status:${chat}`])

    // Real Dispatch writes emit agentOrchestrationChanged and republish immediately.
    runtime.parts.events.emitClientEvent({ type: 'agentOrchestrationChanged' })
    expect(streamed).toEqual([`status:${chat}`, `status:${chat} no-copy`])

    // Unqualified botsChanged also republishes immediately.
    workerChat = false
    runtime.parts.events.emitClientEvent({ type: 'botsChanged' })
    expect(streamed).toEqual([`status:${chat}`, `status:${chat} no-copy`, `status:${chat}`])

    abort.abort()
    workerChecks = 0
    workerChat = true
    runtime.parts.events.emitClientEvent({ type: 'agentOrchestrationChanged' })
    runtime.parts.events.emitClientEvent({ type: 'botsChanged', kinds: ['bot'] })
    expect(workerChecks).toBe(0)
    expect(streamed).toHaveLength(3)
  })

  it('answers a teammate’s status with its protocol and capabilities, nothing of this computer', async () => {
    const response = await call('status.get', undefined)
    const status: object | null = response.ok ? Object(response.result) : null
    expect(status).toMatchObject({
      runtimeId: runtime.parts.host.getRuntimeId(),
      capabilities: runtime.parts.host.getStatus().capabilities,
      authoritativeWindowId: null,
      liveTabCount: 0,
      liveLeafCount: 0
    })
    const shared = new Set(
      'runtimeId rendererGraphEpoch graphStatus authoritativeWindowId liveTabCount liveLeafCount runtimeProtocolVersion minCompatibleRuntimeClientVersion capabilities appVersion protocolVersion minCompatibleMobileVersion'.split(
        ' '
      )
    )
    expect(Object.keys(status ?? {}).filter((key) => !shared.has(key))).toEqual([])
  })

  // The whole share surface, read off each method's own decision: a change here is a security review.
  it('shares exactly these methods, each scoped one with its view', () => {
    // The shared agent's connectors are teammate-connectors.test.ts's.
    const shared = botShareMethodNames(ALL_RPC_METHODS).filter(
      (name) => !/^(bots\.(composio|googleSetup|slack|tools)|google|webhooks)\./.test(name)
    )
    expect(shared.sort()).toEqual(
      [
        'agentSession.cancel',
        'agentSession.currentRequests',
        'agentSession.earlierOperations',
        'agentSession.find',
        'agentSession.history',
        'agentSession.item',
        'agentSession.liveTextShown',
        'agentSession.modelCatalog',
        'agentSession.options',
        'agentSession.queuedMessageDelete',
        'agentSession.queuedMessageEditHold',
        'agentSession.queuedMessageMove',
        'agentSession.queuedMessageSend',
        'agentSession.queuedMessageUpdate',
        'agentSession.queuedMessagesResume',
        'agentSession.queuedMessagesSendAll',
        'agentSession.readVisual',
        'agentSession.readVisualImage',
        'agentSession.respondToApproval',
        'agentSession.respondToQuestion',
        'agentSession.send',
        'agentSession.setOption',
        'agentSession.setTargetSelection',
        'agentSession.subscribe',
        'agentSession.subscribeStatus',
        'agentSession.subscribeTurnCompletions',
        'agentSession.unsubscribe',
        'agentSessionAttachment.read',
        'agentSessionAttachment.readTextChunk',
        'agentSessionAttachment.uploadAbort',
        'agentSessionAttachment.uploadAppend',
        'agentSessionAttachment.uploadCommit',
        'agentSessionAttachment.uploadStart',
        'agentSessionAttachment.uploadStream',
        'bots.agentChoices',
        'bots.avatar.read',
        'bots.chat.open',
        'bots.chat.reset',
        'bots.chatTree',
        'bots.chats',
        'bots.chats.own',
        'bots.chats.search',
        'bots.connection.set',
        'bots.items.owner.comment',
        'bots.items.owner.list',
        'bots.items.owner.mark',
        'bots.items.owner.opened',
        'bots.items.owner.reassign',
        'bots.items.owner.show',
        'bots.items.owner.snooze',
        'bots.items.owner.status',
        'bots.list',
        'bots.offer.answer',
        'bots.plugin.state',
        'bots.roster',
        'bots.session.start',
        'botShare.provisionPhone',
        'botShare.revokePhone',
        'pairing.getEndpoints',
        'pairing.provisionRelay',
        'pairing.renewPhonePass',
        'status.get',
        'bots.activity',
        'bots.discord.state',
        'bots.github.state',
        'bots.lark.state',
        'bots.linear.state',
        'bots.teams.disconnect',
        'bots.teams.state',
        'bots.telegram.state',
        'files.list',
        'files.read',
        'files.readChunk',
        'files.readDir',
        'files.readPreview',
        'files.searchPaths',
        'files.stat',
        'files.watch',
        'bots.teams.file',
        'bots.teams.name',
        'bots.teams.people',
        'bots.teams.offered',
        'bots.teams.setUp',
        'bots.teams.redeem',
        'bots.teams.cancel',
        'bots.teams.wait',
        'bots.update'
      ].sort()
    )
    const scoped = ALL_RPC_METHODS.flatMap((m) =>
      m.share !== 'not-shared' && m.share.kind === 'scoped' ? [m.name] : []
    )
    expect(scoped.sort()).toEqual([...BOT_SHARE_SCOPED_METHODS].sort())
  })
})

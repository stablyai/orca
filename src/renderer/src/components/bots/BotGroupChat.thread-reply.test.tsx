// @vitest-environment happy-dom
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { Editor } from '@tiptap/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type * as BotCatalogModule from '@/lib/bot-catalog'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { AGENT_SESSION_ATTACHMENTS_DIR_NAME } from '../../../../shared/agent-session/agent-session-attachments'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup, BotGroupMessage } from '../../../../shared/bots/bot-group'
import { NativeChatComposerEditorOwner } from '../native-chat/composer/editor/native-chat-composer-editor-owner'
import { clearNativeChatComposerDraftsForTests } from '../native-chat/drafts/native-chat-draft-reset'
import { hydrateNativeChatComposerDrafts } from '../native-chat/drafts/native-chat-composer-draft-load'
import {
  createMemoryNativeChatComposerDraftStorage,
  setNativeChatComposerDraftStorageForTests
} from '../native-chat/drafts/native-chat-composer-draft-storage'

const GROUP_ID = 'group-e2e'
const SCOPE_KEY = `bot-group:${GROUP_ID}`
const RELEASE_SESSION = 'bot-group-member-release'
const REVIEWER_SESSION = 'bot-group-member-reviewer'
const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZE8AAAAASUVORK5CYII=',
  'base64'
)

const testGroup: BotGroup = {
  id: GROUP_ID,
  name: 'Release Engineering',
  hostId: 'local',
  revision: 1,
  createdAt: 1,
  folder: '/work/release-engineering',
  folderWorkspaceId: 'workspace-e2e',
  replyMode: { kind: 'mentions' },
  members: [
    { botId: 'bot-release', sessionId: RELEASE_SESSION },
    { botId: 'bot-reviewer', sessionId: REVIEWER_SESSION }
  ]
}

const testBots: readonly Bot[] = [
  {
    id: 'bot-release',
    name: 'Release Bot',
    hostId: 'local',
    folder: 'release-bot',
    folderWorkspaceId: 'w-release',
    agent: 'claude',
    avatar: null,
    paused: false,
    permissionMode: 'ask',
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    chatSessionId: null,
    linear: null,
    github: null,
    createdAt: 1,
    updatedAt: 1
  },
  {
    id: 'bot-reviewer',
    name: 'Code Reviewer',
    hostId: 'local',
    folder: 'code-reviewer',
    folderWorkspaceId: 'w-reviewer',
    agent: 'codex',
    avatar: null,
    paused: false,
    permissionMode: 'ask',
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    chatSessionId: null,
    linear: null,
    github: null,
    createdAt: 1,
    updatedAt: 1
  }
]

type SqliteBackend = {
  dispatch: (method: string, params: Record<string, unknown>) => Promise<unknown>
  roomMessages: () => BotGroupMessage[]
  waitForDeliveries: () => Promise<void>
  close: () => void
}

const rpcBridge = vi.hoisted((): { current: SqliteBackend | null } => ({ current: null }))

vi.mock('@/lib/bot-group-list', () => ({ useBotGroups: () => [testGroup] }))
vi.mock('@/lib/bot-catalog', async (importOriginal) => {
  const actual = await importOriginal<typeof BotCatalogModule>()
  return { ...actual, useBots: () => testBots }
})
vi.mock('@/lib/bot-group-rpc', () => ({
  callBotGroupRpc: vi.fn(async (_ref: unknown, method: string, params: Record<string, unknown>) => {
    if (!rpcBridge.current) {
      throw new Error(`SQLite RPC backend not initialized for ${method}`)
    }
    return rpcBridge.current.dispatch(method, params)
  })
}))
vi.mock('@/lib/bot-hosts', () => ({
  botRefKey: (bot: { hostId: string; id: string }) => `${bot.hostId}:${bot.id}`,
  botTarget: () => ({ kind: 'local' }),
  callBotRpc: vi.fn(async (_group: unknown, method: string, params: Record<string, unknown>) => {
    if (!rpcBridge.current) {
      throw new Error(`SQLite RPC backend not initialized for ${method}`)
    }
    return rpcBridge.current.dispatch(method, params)
  })
}))
vi.mock('@/lib/bots-changed-window-event', () => ({
  onBotsChanged: () => () => {}
}))
vi.mock('./use-bot-group-room-read', () => ({ useBotGroupRoomRead: () => {} }))
vi.mock('./BotGroupSessionReader', () => ({ BotGroupSessionReader: () => null }))
vi.mock('./BotGroupTranscriptOwner', () => ({
  BotGroupTranscriptOwner: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useBotGroupFileContexts: () => new Map()
}))
vi.mock('./use-bot-group-room-links', () => ({
  useBotGroupLinkContextFor: () => () => null
}))
vi.mock('./BotGroupApprovalDock', () => ({ BotGroupApprovalDock: () => null }))
vi.mock('./use-bot-transcript-follow', () => ({
  useBotTranscriptFollow: () => ({
    transcriptRef: { current: null },
    scrollRef: { current: null },
    contentRef: { current: null },
    scrollerProps: {},
    toolRunScroll: {},
    forwardedGesture: {},
    showJump: false,
    jumpToLatest: vi.fn(),
    scrollMessageToTop: vi.fn()
  })
}))
vi.mock('../native-chat/use-native-chat-surface', () => ({
  useNativeChatSurface: () => ({
    onLinkClick: vi.fn(),
    requestLinkActions: vi.fn(),
    rootRef: { current: null }
  })
}))
vi.mock('../native-chat/NativeChatSurface', () => ({
  NativeChatSurface: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  NativeChatSurfaceFindBar: () => null
}))
vi.mock('../native-chat/NativeChatTranscriptViewport', () => ({
  NativeChatTranscriptViewport: ({
    children,
    overlays
  }: {
    children: React.ReactNode
    overlays?: React.ReactNode
  }) => (
    <div>
      {overlays}
      {children}
    </div>
  )
}))
vi.mock('../native-chat/NativeChatTranscriptColumn', () => ({
  NativeChatTranscriptColumn: ({ children }: { children: React.ReactNode }) => <div>{children}</div>
}))

import { BotGroupChat } from './BotGroupChat'

type MainSqliteBackendModules = {
  OrchestrationDb: new (path: string) => { close: () => void }
  runtimeBotGroups: (runtime: unknown) => {
    store: {
      put: (group: BotGroup) => void
      append: (message: Omit<BotGroupMessage, 'sequence'>) => BotGroupMessage
      roomMessages: (groupId: string, threadId: string | undefined) => BotGroupMessage[]
    }
    deliveries: { size: number }
  }
  RpcDispatcher: new (input: { runtime: unknown; methods: readonly unknown[] }) => {
    dispatch: (
      request: { id: string; authToken: string; method: string; params: unknown },
      options: { caller: unknown; callerScope: unknown }
    ) => Promise<{ ok: true; result: unknown } | { ok: false; error: { message: string } }>
  }
  BOT_GROUP_METHODS: readonly unknown[]
  DESKTOP_RPC_CALLER: unknown
  OWNER_RPC_CALLER_SCOPE: unknown
  setStructuredAgentSessionHost: (host: unknown) => void
  AgentSessionAttachmentStore: new (
    rootDir: string,
    options: { hasSession: (sessionId: string) => boolean }
  ) => { rootDir: string }
  setAgentSessionAttachmentStore: (
    store: unknown,
    claimer?: ((sessionId: string, body: unknown) => Promise<void>) | null
  ) => void
}

let sqliteModules: MainSqliteBackendModules | null = null

beforeAll(async () => {
  const [
    { OrchestrationDb },
    { runtimeBotGroups },
    { RpcDispatcher },
    { BOT_GROUP_METHODS },
    { DESKTOP_RPC_CALLER },
    { OWNER_RPC_CALLER_SCOPE },
    { setStructuredAgentSessionHost },
    { AgentSessionAttachmentStore },
    { setAgentSessionAttachmentStore }
  ] = await Promise.all([
    vi.importActual<{
      OrchestrationDb: MainSqliteBackendModules['OrchestrationDb']
    }>('../../../../main/runtime/orchestration/db/orchestration-db'),
    vi.importActual<{
      runtimeBotGroups: MainSqliteBackendModules['runtimeBotGroups']
    }>('../../../../main/bots/bot-group-runtime'),
    vi.importActual<{
      RpcDispatcher: MainSqliteBackendModules['RpcDispatcher']
    }>('../../../../main/runtime/rpc/dispatcher'),
    vi.importActual<{ BOT_GROUP_METHODS: MainSqliteBackendModules['BOT_GROUP_METHODS'] }>(
      '../../../../main/runtime/rpc/methods/bot-groups'
    ),
    vi.importActual<{ DESKTOP_RPC_CALLER: unknown }>(
      '../../../../main/runtime/rpc/callers/rpc-caller-identity'
    ),
    vi.importActual<{ OWNER_RPC_CALLER_SCOPE: unknown }>(
      '../../../../main/runtime/rpc/callers/rpc-caller-scope'
    ),
    vi.importActual<{ setStructuredAgentSessionHost: (host: unknown) => void }>(
      '../../../../main/native-chat/agent-session-wire/host/structured-agent-session-registry'
    ),
    vi.importActual<{
      AgentSessionAttachmentStore: MainSqliteBackendModules['AgentSessionAttachmentStore']
    }>('../../../../main/native-chat/agent-session-attachments/agent-session-attachment-store'),
    vi.importActual<{
      setAgentSessionAttachmentStore: MainSqliteBackendModules['setAgentSessionAttachmentStore']
    }>(
      '../../../../main/native-chat/agent-session-attachments/agent-session-attachment-store-registry'
    )
  ])

  sqliteModules = {
    OrchestrationDb,
    runtimeBotGroups,
    RpcDispatcher,
    BOT_GROUP_METHODS,
    DESKTOP_RPC_CALLER,
    OWNER_RPC_CALLER_SCOPE,
    setStructuredAgentSessionHost,
    AgentSessionAttachmentStore,
    setAgentSessionAttachmentStore
  }
})

async function openSqliteBotGroupBackend(
  dbPath: string,
  modules: MainSqliteBackendModules
): Promise<SqliteBackend & { groups: ReturnType<MainSqliteBackendModules['runtimeBotGroups']> }> {
  const db = new modules.OrchestrationDb(dbPath)
  const runtime = {
    getRuntimeId: () => 'bot-group-thread-reply-e2e',
    getOrchestrationDb: () => db,
    bots: { list: () => testBots, assertEnabled() {}, enabled: () => true },
    notifyBotGroupsChanged() {},
    notifyMessageArrived() {},
    ensureStructuredAgentSessionHost: async () => {}
  }
  const groups = modules.runtimeBotGroups(runtime)
  const dispatcher = new modules.RpcDispatcher({ runtime, methods: modules.BOT_GROUP_METHODS })
  let closed = false

  return {
    groups,
    dispatch: async (method, params) => {
      const response = await dispatcher.dispatch(
        { id: randomUUID(), authToken: '', method, params },
        { caller: modules.DESKTOP_RPC_CALLER, callerScope: modules.OWNER_RPC_CALLER_SCOPE }
      )
      if (!response.ok) {
        throw new Error(response.error.message)
      }
      return response.result
    },
    roomMessages: () => groups.store.roomMessages(GROUP_ID, undefined),
    waitForDeliveries: async () => {
      await waitFor(() => {
        expect(groups.deliveries.size).toBe(0)
      })
    },
    close: () => {
      if (!closed) {
        closed = true
        db.close()
      }
    }
  }
}

function mountedPromptEditor(container: HTMLElement): { textbox: HTMLElement; editor: Editor } {
  const textbox = within(container).getByRole('textbox')
  if (!('editor' in textbox) || !(textbox.editor instanceof Editor)) {
    throw new Error('Real NativeChatPromptEditor is not mounted')
  }
  return { textbox, editor: textbox.editor }
}

const originalWindowApi = window.api
const originalFolderWorkspaces = useAppStore.getState().folderWorkspaces
let tempDir: string | null = null
let resetAttachments: (() => void) | null = null
let resetHost: (() => void) | null = null

beforeEach(async () => {
  clearNativeChatComposerDraftsForTests()
  setNativeChatComposerDraftStorageForTests(createMemoryNativeChatComposerDraftStorage())
  await hydrateNativeChatComposerDrafts()
})

afterEach(async () => {
  cleanup()
  if (rpcBridge.current) {
    await rpcBridge.current.waitForDeliveries().catch(() => undefined)
    rpcBridge.current.close()
    rpcBridge.current = null
  }
  resetAttachments?.()
  resetAttachments = null
  resetHost?.()
  resetHost = null
  if (tempDir) {
    rmSync(tempDir, { recursive: true, force: true })
    tempDir = null
  }
  window.api = originalWindowApi
  useAppStore.setState({ folderWorkspaces: originalFolderWorkspaces })
  clearNativeChatComposerDraftsForTests()
  vi.clearAllMocks()
})

describe('BotGroupChat real NativeChatComposer + real SQLite turn-level reply flow', () => {
  it('focuses the real bottom composer, preserves real draft/attachment/mentions, submits via real composer, and persists under the 2nd bot turn across SQLite reopen', async () => {
    const modules = sqliteModules
    if (!modules) {
      throw new Error('SQLite backend modules failed to initialize in beforeAll')
    }
    tempDir = mkdtempSync(join(tmpdir(), 'orca-bot-group-thread-reply-'))
    const dbPath = join(tempDir, 'orca.db')
    const attachmentPath = join(tempDir, 'lock-trace.png')
    writeFileSync(attachmentPath, ONE_PIXEL_PNG)

    const initialBackend = await openSqliteBotGroupBackend(dbPath, modules)
    rpcBridge.current = initialBackend
    initialBackend.groups.store.put(testGroup)
    initialBackend.groups.store.append({
      id: 'msg-shared',
      groupId: GROUP_ID,
      createdAt: 1_700_000_000_000,
      text: '@Release Bot @Code Reviewer Can we cut the v2.4 release candidate today?',
      author: { kind: 'owner' },
      turns: [
        {
          operationId: 'op-1',
          botId: 'bot-release',
          botName: 'Release Bot',
          avatar: null,
          agent: 'claude',
          sessionId: RELEASE_SESSION,
          reply: 'CI is green and builds are staged.',
          outcome: 'success',
          durationMs: 2100
        },
        {
          operationId: 'op-2',
          botId: 'bot-reviewer',
          botName: 'Code Reviewer',
          avatar: null,
          agent: 'codex',
          sessionId: REVIEWER_SESSION,
          reply: 'One blocker left: index backfill write lock needs chunking.',
          outcome: 'success',
          durationMs: 3200
        }
      ]
    })

    const attachmentStore = new modules.AgentSessionAttachmentStore(
      join(tempDir, AGENT_SESSION_ATTACHMENTS_DIR_NAME),
      {
        hasSession: (sessionId) => sessionId === RELEASE_SESSION || sessionId === REVIEWER_SESSION
      }
    )
    const claimedSessions: string[] = []
    modules.setAgentSessionAttachmentStore(attachmentStore, async (sessionId) => {
      claimedSessions.push(sessionId)
    })
    resetAttachments = () => modules.setAgentSessionAttachmentStore(null, null)

    const deliveredSessions: string[] = []
    modules.setStructuredAgentSessionHost({
      deps: {
        store: {
          requireWritableRecord: () => ({ lease: { runtimeFence: 1 } })
        }
      },
      journalReads: async () => ({
        operationSent: async () => false
      }),
      send: async (
        _caller: unknown,
        request: { envelope: { sessionId: string; clientOperationId: string } }
      ) => {
        deliveredSessions.push(request.envelope.sessionId)
        return {
          ok: true,
          value: {
            clientMessageId: request.envelope.clientOperationId,
            revision: 1,
            submission: {
              clientMessageId: request.envelope.clientOperationId,
              dispatchState: 'accepted'
            }
          }
        }
      },
      waitForSendSettlement: async (_sessionId: string, clientMessageId: string) => ({
        ok: true,
        value: {
          clientMessageId,
          revision: 1,
          submission: { clientMessageId, dispatchState: 'accepted' }
        }
      })
    })
    resetHost = () => modules.setStructuredAgentSessionHost(null)

    useAppStore.setState({
      folderWorkspaces: [
        makeFolderWorkspace({
          id: testGroup.folderWorkspaceId,
          folderPath: testGroup.folder,
          name: testGroup.name
        })
      ]
    })

    const apiStub = {
      ...originalWindowApi,
      shell: {
        ...originalWindowApi?.shell,
        pickAttachments: vi.fn(async () => [attachmentPath])
      },
      fs: {
        ...originalWindowApi?.fs,
        stat: vi.fn(async ({ filePath }: { filePath: string }) => {
          const stats = statSync(filePath)
          return {
            size: stats.size,
            isFile: stats.isFile(),
            isDirectory: stats.isDirectory(),
            mtimeMs: stats.mtimeMs
          }
        }),
        readFile: vi.fn(async () => ({
          content: ONE_PIXEL_PNG.toString('base64'),
          encoding: 'base64',
          isBinary: true,
          isImage: true,
          mimeType: 'image/png',
          size: ONE_PIXEL_PNG.length
        }))
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Test only exercises shell.pickAttachments and fs.stat/readFile through the real NativeChatComposer attachment intake.
    window.api = apiStub as unknown as typeof window.api

    const view = render(
      <TooltipProvider>
        <NativeChatComposerEditorOwner>
          <BotGroupChat roomId={GROUP_ID} tabId="tab-e2e" isVisible isFocusedGroup />
        </NativeChatComposerEditorOwner>
      </TooltipProvider>
    )

    await waitFor(() => {
      expect(view.container.querySelector('[data-thread-node-id="turn:op-2"]')).not.toBeNull()
    })

    // Single real unified bottom composer only — zero inline per-message composers or UI move/split buttons.
    const composers = view.container.querySelectorAll<HTMLElement>(
      `[data-native-chat-composer-scope="${SCOPE_KEY}"]`
    )
    expect(composers).toHaveLength(1)
    const composerRoot = composers[0]!
    expect(screen.getAllByRole('textbox')).toHaveLength(1)
    expect(view.container.querySelectorAll('textarea')).toHaveLength(0)
    expect(screen.queryByRole('button', { name: /move|split|detach/i })).toBeNull()

    // Type real draft text in the real Tiptap/ProseMirror composer and attach a real PNG via the real Attach button.
    const { textbox, editor } = mountedPromptEditor(view.container)
    act(() => {
      editor.view.dispatch(
        editor.state.tr.insertText('please confirm the rollback lock behavior', 1)
      )
    })
    fireEvent.click(within(composerRoot).getByRole('button', { name: 'Attach file' }))
    await waitFor(() => {
      expect(composerRoot.textContent).toContain('Image #1')
      expect(
        composerRoot.querySelector(
          'img[alt="lock-trace.png"], [aria-label*="lock-trace.png"], [title*="lock-trace.png"]'
        )
      ).not.toBeNull()
    })

    // Click Reply on the 2nd bot answer (Code Reviewer / op-2).
    const secondTurnEl = view.container.querySelector<HTMLElement>(
      '[data-thread-node-id="turn:op-2"]'
    )!
    const replyToSecondBot = within(secondTurnEl).getByRole('button', {
      name: /Reply to Code Reviewer/i
    })
    replyToSecondBot.focus()
    expect(document.activeElement).toBe(replyToSecondBot)

    fireEvent.click(replyToSecondBot)

    // Real DOM focus moves into the real bottom composer's editable input.
    await waitFor(() => {
      expect(composerRoot.contains(document.activeElement)).toBe(true)
      expect(document.activeElement).toBe(textbox)
    })

    // Dismissible reply banner shows exact turn target (Code Reviewer / op-2).
    const banner = view.container.querySelector('[data-bot-group-reply-banner]')
    expect(banner).not.toBeNull()
    expect(banner?.getAttribute('data-reply-message-id')).toBe('msg-shared')
    expect(banner?.getAttribute('data-reply-operation-id')).toBe('op-2')
    expect(banner?.textContent).toContain('Replying to Code Reviewer:')

    // Existing draft text and image attachment survive in the real composer, with @Code Reviewer prefixed.
    await waitFor(() => {
      expect(editor.state.doc.textContent).toContain('@Code Reviewer')
      expect(editor.state.doc.textContent).toContain('please confirm the rollback lock behavior')
    })
    expect(composerRoot.textContent).toContain('Image #1')

    // Explicit multi-bot mentions in the real composer survive clicking Reply again without clobbering.
    act(() => {
      editor.view.dispatch(editor.state.tr.insertText('@Release Bot ', 1))
    })
    fireEvent.click(replyToSecondBot)
    await waitFor(() => {
      expect(editor.state.doc.textContent).toContain(
        '@Release Bot @Code Reviewer please confirm the rollback lock behavior'
      )
    })
    expect(composerRoot.textContent).toContain('Image #1')

    // Submit through the real NativeChatComposer Send button.
    const sendButton = within(composerRoot).getByRole('button', {
      name: /^Send/i
    })
    fireEvent.click(sendButton)

    // Message persists in real SQLite with exact turn-level displayPlacement and immutable causal root fields.
    await waitFor(() => {
      const persisted = initialBackend.roomMessages()
      expect(persisted).toHaveLength(2)
    })
    const [, sentMessage] = initialBackend.roomMessages()
    expect(sentMessage).toMatchObject({
      displayPlacement: {
        kind: 'attach',
        messageId: 'msg-shared',
        operationId: 'op-2'
      }
    })
    expect(sentMessage.text).toContain(
      '@Release Bot @Code Reviewer please confirm the rollback lock behavior'
    )
    expect(sentMessage.rootRequestId).toBeUndefined()
    expect(sentMessage.rootSequence).toBeUndefined()
    expect(sentMessage.images).toHaveLength(1)
    expect(sentMessage.images?.[0]?.name).toBe('lock-trace.png')
    expect(statSync(sentMessage.images![0]!.path).isFile()).toBe(true)
    expect(claimedSessions).toEqual(expect.arrayContaining([RELEASE_SESSION, REVIEWER_SESSION]))

    // Reply banner clears and new reply renders directly under the 2nd bot turn, not the 1st.
    await waitFor(() => {
      expect(view.container.querySelector('[data-bot-group-reply-banner]')).toBeNull()
      const updatedSecondTurn = view.container.querySelector('[data-thread-node-id="turn:op-2"]')!
      expect(updatedSecondTurn.textContent).toContain('please confirm the rollback lock behavior')
    })
    expect(
      view.container.querySelector('[data-thread-node-id="turn:op-1"]')!.textContent
    ).not.toContain('please confirm the rollback lock behavior')

    // Real reload: unmount, wait for deliveries, close SQLite, reopen fresh OrchestrationDb + BotGroupRuntime on same file, remount.
    view.unmount()
    await initialBackend.waitForDeliveries()
    expect(deliveredSessions).toEqual(expect.arrayContaining([RELEASE_SESSION, REVIEWER_SESSION]))
    initialBackend.close()

    const reopenedBackend = await openSqliteBotGroupBackend(dbPath, modules)
    rpcBridge.current = reopenedBackend

    const reloaded = render(
      <TooltipProvider>
        <NativeChatComposerEditorOwner>
          <BotGroupChat roomId={GROUP_ID} tabId="tab-e2e" isVisible isFocusedGroup />
        </NativeChatComposerEditorOwner>
      </TooltipProvider>
    )

    await waitFor(() => {
      const reloadedSecondTurn = reloaded.container.querySelector(
        '[data-thread-node-id="turn:op-2"]'
      )
      expect(reloadedSecondTurn).not.toBeNull()
      expect(reloadedSecondTurn?.textContent).toContain('please confirm the rollback lock behavior')
    })

    expect(
      reloaded.container.querySelector('[data-thread-node-id="turn:op-1"]')!.textContent
    ).not.toContain('please confirm the rollback lock behavior')
    expect(reloaded.container.querySelectorAll('[data-thread-root]')).toHaveLength(1)
  })
})

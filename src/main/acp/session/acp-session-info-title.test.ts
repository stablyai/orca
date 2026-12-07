import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionStatusEvent } from '../../../shared/agent-session/agent-session-wire'
import { agentSessionProviderHandleKey } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import type { AgentSessionProviderHandle } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { createQueuedMessageTestRig } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { HOST_TEST_SESSION } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { StructuredAgentSessionAdapterRouter } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-router'
import { StructuredAgentRegistry } from '../../native-chat/agent-session-wire/providers/structured-agent-registry'
import { createStructuredChatNamingHandler } from '../../native-chat/structured-chat-naming'
import { acpConversationTitleSyncDeps } from '../../runtime/agent-session/naming/claude-user-rename'
import { createStructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { acpLaunchSpecFor } from '../launch/acp-launch-registry'
import { FakeAcpChild } from '../process/testing/acp-scripted-connection.test-fixture'
import { AcpScriptedAgent } from '../process/testing/acp-scripted-agent.test-support'
import { acpStructuredAgentDefinition } from './acp-structured-agent-definitions'
import { AcpStructuredSessionAdapter } from './acp-structured-session-adapter'
import { AcpSessionTitleTracker } from '../timeline/acp-session-title'

const MAIN_SESSION = 'acp-main-session'
const CHILD_SESSION = 'acp-child-session'
const disposals: (() => Promise<void>)[] = []

function promptText(params: unknown): string {
  if (typeof params !== 'object' || params === null || !('prompt' in params)) {
    return ''
  }
  const { prompt } = params
  if (!Array.isArray(prompt)) {
    return ''
  }
  for (const block of prompt) {
    if (
      typeof block === 'object' &&
      block !== null &&
      'type' in block &&
      block.type === 'text' &&
      'text' in block &&
      typeof block.text === 'string'
    ) {
      return block.text
    }
  }
  return ''
}

afterEach(async () => {
  for (const dispose of disposals.splice(0)) {
    await dispose()
  }
})

async function openAcpChat(
  options: {
    reopenWithTitle?: string
    initialNewTitle?: string | null
    failLoadToNewSessionId?: string
    promptHandler?: (
      agent: AcpScriptedAgent,
      request: Parameters<AcpScriptedAgent['reply']>[0]
    ) => void
  } = {}
) {
  const spec = acpLaunchSpecFor('omp')!
  const agents: AcpScriptedAgent[] = []
  let loadCount = 0
  let newSessionId = MAIN_SESSION
  const makeAgent = () => {
    const next = new AcpScriptedAgent()
    next.on('initialize', (request) =>
      next.reply(request, {
        protocolVersion: 1,
        agentInfo: { name: 'omp', title: 'omp', version: '19.4.3' },
        agentCapabilities: { loadSession: true }
      })
    )
    next.on('session/new', (request) => {
      next.reply(request, { sessionId: newSessionId })
      if (options.initialNewTitle !== undefined) {
        next.notify('session/update', {
          sessionId: newSessionId,
          update: {
            sessionUpdate: 'session_info_update',
            title: options.initialNewTitle
          }
        })
      }
    })
    next.on('session/load', (request) => {
      loadCount += 1
      if (options.failLoadToNewSessionId) {
        newSessionId = options.failLoadToNewSessionId
        next.fail(request, -32002, 'Resource not found')
        return
      }
      if (options.reopenWithTitle !== undefined) {
        next.notify('session/update', {
          sessionId: MAIN_SESSION,
          update: {
            sessionUpdate: 'session_info_update',
            title: options.reopenWithTitle
          }
        })
      }
      next.reply(request, {})
    })
    next.on('session/prompt', (request) => {
      if (options.promptHandler) {
        options.promptHandler(next, request)
        return
      }
      next.reply(request, { stopReason: 'end_turn' })
    })
    agents.push(next)
    return next
  }

  let host: StructuredAgentSessionHost | undefined
  const publishedNames: (string | null)[] = []
  const retitled: { workspaceId: string; sessionId: string }[] = []
  const logger = createStructuredAgentSessionLogger()
  const naming = createStructuredChatNamingHandler({
    getStore: () => host?.deps.store ?? null,
    getSettings: () => ({ nativeChatAutoName: false }),
    readFirstPrompt: async () => '',
    readJournalFirstPrompt: async () => '',
    workerTaskTitle: () => null,
    generate: async () => null,
    onNamed: (workspaceId, sessionId) => {
      host?.publishConversationName(sessionId)
      retitled.push({ workspaceId, sessionId })
    },
    logger
  })

  const launch = async (input?: {
    identity?: { providerHandle?: AgentSessionProviderHandle | null }
  }) => {
    const handle = input?.identity?.providerHandle ?? null
    return {
      spec,
      command: spec.command,
      prefixArgs: [],
      args: [],
      cwd: tmpdir(),
      env: {},
      envToDelete: [],
      fullAccess: false,
      resume: handle
        ? {
            sessionId: handle.nativeId,
            key: agentSessionProviderHandleKey(handle),
            mayBeUnsaved: async () => false,
            lossKeys: []
          }
        : null
    }
  }
  const makeAdapter = () =>
    new AcpStructuredSessionAdapter({
      spec,
      resolveLaunch: launch,
      readLaunch: () => launch(),
      dataDirectory: tmpdir(),
      readProcessStartTime: async () => 1,
      stopGraceMs: 1,
      connect: (input, connectOptions) => new FakeAcpChild(input, connectOptions, makeAgent()),
      ...acpConversationTitleSyncDeps({
        source: spec.agent,
        store: {
          getRecord: (sessionId) => host?.deps.store.getRecord(sessionId) ?? null,
          updateRecord: (sessionId, command) => host!.deps.store.updateRecord(sessionId, command)
        },
        naming,
        logger
      }),
      onDispatchSettledLate: (settlement) => host?.settleLateDispatch(settlement),
      onEvent: (event) => host?.handleAdapterEvent(event)
    })

  let adapter = makeAdapter()
  const adapterProxy = new Proxy(adapter, {
    get: (_target, property) => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: forwards a known property of the current adapter instance.
      const value = adapter[property as keyof AcpStructuredSessionAdapter]
      return typeof value === 'function' ? value.bind(adapter) : value
    }
  })
  const registry = new StructuredAgentRegistry([
    { definition: acpStructuredAgentDefinition(spec), adapter: adapterProxy }
  ])
  const router = new StructuredAgentSessionAdapterRouter(registry, () => adapter.closeAll())
  const rig = await createQueuedMessageTestRig({
    attach: {
      provider: 'omp',
      agent: 'omp',
      providerHandle: undefined,
      accountHome: {
        variable: 'PI_CODING_AGENT_DIR',
        path: join(tmpdir(), 'agent-account')
      }
    },
    hostDeps: { agents: registry, adapter: router, conversationNaming: naming }
  })
  host = rig.host
  const stopStatus = host.subscribeStatus({
    id: 'test-subscriber',
    emit: (event: AgentSessionStatusEvent) => {
      if (event.type === 'snapshot') {
        const entry = event.conversationNames?.find((row) => row.sessionId === HOST_TEST_SESSION)
        if (entry) {
          publishedNames.push(entry.conversationName)
        }
      }
    }
  })
  disposals.push(async () => {
    stopStatus()
    await router.closeAll()
    await rig.dispose()
    agents.forEach((scripted) => scripted.close())
  })

  const sendAndAccept = async (text: string) => {
    const send = rig.send(text)
    expect(await send.result).toMatchObject({ ok: true })
    await eventually(async () => {
      expect(await rig.submission(send.id)).toMatchObject({ dispatchState: 'accepted' })
    })
  }

  const notifyTitle = (update: Record<string, unknown>, sessionId: string = newSessionId): void => {
    agents.at(-1)!.notify('session/update', {
      sessionId,
      update: { sessionUpdate: 'session_info_update', ...update }
    })
  }

  const relaunch = async () => {
    await adapter.closeAll()
    adapter = makeAdapter()
  }

  const currentName = () => host!.deps.store.getRecord(HOST_TEST_SESSION)?.conversationName ?? null

  return {
    host: () => host!,
    adapter: () => adapter,
    relaunch,
    publishedNames,
    retitled,
    currentName,
    notifyTitle,
    sendAndAccept,
    getLoadCount: () => loadCount
  }
}

describe('ACP session_info_update title sync', () => {
  it('syncs main-session title changes to the host and status subscribers while deduplicating and ignoring invalid/child updates', async () => {
    const chat = await openAcpChat({ initialNewTitle: null })
    await chat.sendAndAccept('hello')

    chat.notifyTitle({ title: '  Renamed\n\tSession  ' })
    await vi.waitFor(() => {
      expect(chat.currentName()).toBe('Renamed Session')
      expect(chat.publishedNames.at(-1)).toBe('Renamed Session')
    })
    const retitleCount = chat.retitled.length

    // Repeats, meta-only updates, blank/null titles, and child sessions must not re-fire or clear baseline.
    chat.notifyTitle({ title: 'Renamed Session' })
    chat.notifyTitle({ _meta: { 'opencode/compaction': { status: 'started' } } })
    chat.notifyTitle({ title: '   ' })
    chat.notifyTitle({ title: null })
    chat.notifyTitle({ title: 'Renamed Session' })
    chat.notifyTitle({ title: 'Subagent Title' }, CHILD_SESSION)

    chat.notifyTitle({ title: 'Second Title' })
    await vi.waitFor(() => {
      expect(chat.currentName()).toBe('Second Title')
    })
    expect(chat.retitled.length).toBe(retitleCount + 1)

    chat.notifyTitle({ title: 'Renamed Session' })
    await vi.waitFor(() => {
      expect(chat.currentName()).toBe('Renamed Session')
    })
  })

  it('protects an existing manual Orca rename from a new session initial auto-title, while forwarding later changes and explicit /rename', async () => {
    const chat = await openAcpChat({
      promptHandler: (agent, request) => {
        const text = promptText(request.params)
        if (text.startsWith('/rename ')) {
          agent.notify('session/update', {
            sessionId: MAIN_SESSION,
            update: { sessionUpdate: 'session_info_update', title: text.slice('/rename '.length) }
          })
        } else {
          agent.notify('session/update', {
            sessionId: MAIN_SESSION,
            update: { sessionUpdate: 'session_info_update', title: 'Auto Turn 1 Title' }
          })
        }
        agent.reply(request, { stopReason: 'end_turn' })
      }
    })
    await chat.host().setUserConversationName(HOST_TEST_SESSION, 'My Manual Tab', 'rename')

    await chat.sendAndAccept('list files')
    await vi.waitFor(() => {
      expect(
        chat.host().deps.store.getRecord(HOST_TEST_SESSION)?.providerConversationTitle
      ).toEqual({ providerSessionId: MAIN_SESSION, title: 'Auto Turn 1 Title' })
    })
    expect(chat.currentName()).toBe('My Manual Tab')

    await chat.sendAndAccept('/rename Explicit Rename')
    await vi.waitFor(() => {
      expect(chat.currentName()).toBe('Explicit Rename')
    })
  })

  it('treats session/load titles as baseline and restores persisted baselines across cold restarts without clobbering manual renames', async () => {
    const chat = await openAcpChat({ reopenWithTitle: 'Existing Title' })
    await chat.sendAndAccept('hello')
    await chat.host().setUserConversationName(HOST_TEST_SESSION, 'Manual Orca Title', 'rename')

    await chat.adapter().closeAll()
    await chat.sendAndAccept('continue after reload')
    expect(chat.getLoadCount()).toBe(1)

    chat.notifyTitle({ title: 'Existing Title' })
    expect(chat.currentName()).toBe('Manual Orca Title')

    // Cold restart with a title-less reload restores the persisted baseline.
    await chat.relaunch()
    await chat.sendAndAccept('after cold restart')
    chat.notifyTitle({ title: 'Existing Title' })
    expect(chat.currentName()).toBe('Manual Orca Title')

    chat.notifyTitle({ title: 'Renamed After Relaunch' })
    await vi.waitFor(() => {
      expect(chat.currentName()).toBe('Renamed After Relaunch')
    })
  })

  it('seeds baseline on a pre-upgrade title-less resume without clobbering, while honoring an explicit /rename first turn', async () => {
    const chat = await openAcpChat({
      promptHandler: (agent, request) => {
        const text = promptText(request.params)
        if (text.startsWith('/rename ')) {
          agent.notify('session/update', {
            sessionId: MAIN_SESSION,
            update: { sessionUpdate: 'session_info_update', title: text.slice('/rename '.length) }
          })
        }
        agent.reply(request, { stopReason: 'end_turn' })
      }
    })
    await chat.sendAndAccept('first turn without title')
    await chat.host().setUserConversationName(HOST_TEST_SESSION, 'Keep Manual Name', 'rename')

    await chat.relaunch()
    await chat.sendAndAccept('normal turn after upgrade')
    // No persisted baseline existed: first live non-rename snapshot seeds baseline without overwriting.
    chat.notifyTitle({ title: 'Stale Provider Title' })
    await vi.waitFor(() => {
      expect(
        chat.host().deps.store.getRecord(HOST_TEST_SESSION)?.providerConversationTitle
      ).toEqual({ providerSessionId: MAIN_SESSION, title: 'Stale Provider Title' })
    })
    expect(chat.currentName()).toBe('Keep Manual Name')

    // Clear persisted title to simulate another pre-upgrade relaunch, then run explicit /rename directly.
    await chat.host().deps.store.updateRecord(HOST_TEST_SESSION, {
      kind: 'provider-title',
      title: null,
      now: 1_000
    })
    await chat.relaunch()
    await chat.sendAndAccept('/rename Direct First Rename')
    await vi.waitFor(() => {
      expect(chat.currentName()).toBe('Direct First Rename')
    })
  })

  it('scopes persisted baselines by providerSessionId and keeps active baselines independent of shared cache eviction', async () => {
    const chat = await openAcpChat({ failLoadToNewSessionId: 'acp-replacement-session' })
    await chat.sendAndAccept('hello')
    chat.notifyTitle({ title: 'Old Session Title' })
    await vi.waitFor(() => {
      expect(chat.currentName()).toBe('Old Session Title')
    })

    // Cold relaunch where session/load fails and opens a replacement session: renaming to the old title still applies.
    await chat.relaunch()
    await chat.sendAndAccept('start replacement')
    await chat.host().setUserConversationName(HOST_TEST_SESSION, 'Temp Name', 'rename')
    chat.notifyTitle({ title: 'Different Title' })
    chat.notifyTitle({ title: 'Old Session Title' })
    await vi.waitFor(() => {
      expect(chat.currentName()).toBe('Old Session Title')
    })

    const shared = new Map<string, string>()
    const tracker = new AcpSessionTitleTracker(shared)
    expect(
      tracker.observe(
        MAIN_SESSION,
        { sessionUpdate: 'session_info_update', title: 'Original' },
        { live: true }
      )
    ).toEqual({ title: 'Original', changedFromBaseline: false })
    shared.clear()
    expect(
      tracker.observe(
        MAIN_SESSION,
        { sessionUpdate: 'session_info_update', title: 'Original' },
        { live: true }
      )
    ).toBeNull()
  })
})

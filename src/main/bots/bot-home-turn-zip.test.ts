import { mkdir, unlink, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { expect, it } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../shared/agent-session/journal/agent-session-journal-types'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '../../shared/agent-session/journal/agent-session-journal-item-key'
import { attachmentBase64Ranges } from '../../shared/agent-session/agent-session-attachment-paged-read'
import { STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY } from '../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { attachmentTextChunkSchema } from '../../shared/attachment-text/attachment-text-source'
import { formatNativeChatFileReference } from '../../shared/native-chat/input/composer/agent-image-paste'
import { nativeChatAttachmentPaths } from '../../shared/native-chat/attachments/native-chat-text-attachment-references'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { createQueuedMessageTestRig } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION as CHAT,
  HOST_TEST_THREAD
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { openTestAgentSessionDatabase } from '../runtime/agent-session/records/agent-session-record-store-test-harness'
import {
  installAgentSessionAttachments,
  stopAgentSessionAttachments
} from '../runtime/agent-session/installation/structured-agent-session-attachment-wiring'
import { subscribeTurnContextFeeds } from '../runtime/agent-session/installation/structured-agent-session-turn-context-feeds'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { RpcDispatcher } from '../runtime/rpc/dispatcher'
import { STRUCTURED_AGENT_SESSION_ATTACHMENT_METHODS } from '../runtime/rpc/methods/structured-sessions/attachments/structured-agent-session-attachments'
import { botSessionHooks } from './bot-turn-ended'
import { makeTestBot } from './bot.test-fixture'

const ZIP = Buffer.from(
  'UEsDBBQAAAAAALuyk10he8KbJAAAACQAAAANAAAAc3ludGhldGljLnR4dFN5bnRoZXRpYyBaSVAgZm9yIE9yY2EgaXNzdWUgNzQzNzAuClBLAQIUAxQAAAAAALuyk10he8KbJAAAACQAAAANAAAAAAAAAAAAAACAAQAAAABzeW50aGV0aWMudHh0UEsFBgAAAAABAAEAOwAAAE8AAAAAAA==',
  'base64'
)

it('delivers the final Home ZIP by its original name and bytes only to a caller with chat access', async () => {
  const bot = makeTestBot({ chatSessionId: CHAT, agent: 'claude' })
  const workspaceId = folderWorkspaceKey(bot.folderWorkspaceId)
  const rig = await createQueuedMessageTestRig({
    agent: 'claude',
    location: { workspaceId, workspaceKind: 'folder', executionHostId: 'local', wslDistro: null }
  })
  const home = join(rig.root, 'bot-home')
  const archive = join(home, 'release notes.zip')
  await mkdir(home)
  await writeFile(archive, ZIP)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: synthetic bot and workspace routing; the journal, guards and read methods are real.
  const runtime = {
    bots: { list: () => [bot], enabled: () => true },
    resolveRuntimeFileTarget: async () => ({ worktree: { path: home }, executionHostId: 'local' }),
    getRuntimeId: () => 'zip-test-host',
    ensureStructuredAgentSessionHost: async () => rig.host
  } as unknown as OrcaRuntimeService
  const install = async () => {
    setStructuredAgentSessionHost(rig.host)
    installAgentSessionAttachments({
      stateDirectory: rig.root,
      store: rig.store,
      journalDatabase: await openTestAgentSessionDatabase(rig.root),
      logger: rig.host.deps.logger
    })
  }
  try {
    await install()
    subscribeTurnContextFeeds(
      rig.host,
      { turnReplied: botSessionHooks(runtime).turnReplied },
      async () => {}
    )
    await rig.host.setSessionTabVisibility(CHAT, true)
    const requestId = await rig.workingSend({ personsMessage: true })
    await rig.host.settleLateDispatch({
      sessionId: CHAT,
      clientMessageId: requestId,
      providerIdentity: { provider: 'claude', sessionId: HOST_TEST_THREAD, uuid: 'zip-prompt' }
    })
    const turnId = 'zip-turn'
    const turn = { provider: 'claude' as const, sessionId: HOST_TEST_THREAD, uuid: turnId }
    const reply = { ...turn, uuid: 'zip-reply' }
    const turnBody = {
      kind: 'turn' as const,
      turnId,
      userItemId: agentJournalSubmissionKey(requestId),
      startedAt: HOST_TEST_NOW
    }
    const events = rig.providerEvents()
    events.appendItem(
      turn,
      { ...turnBody, state: 'running' },
      { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    events.publish()
    await rig.host.flushStreamedEvents(CHAT)
    await eventually(() => expect(rig.host.publishedWork(CHAT)?.activeTurn?.turnId).toBe(turnId))
    events.appendItem(
      reply,
      {
        kind: 'message',
        role: 'assistant',
        blocks: [
          { type: 'text', text: `Here is the ZIP.\n\n${formatNativeChatFileReference(archive)}` }
        ]
      },
      { turnScope: { kind: 'turn', turnItemId: agentJournalItemKey(turn) } }
    )
    events.appendItem(
      turn,
      { ...turnBody, state: 'completed', outcome: 'success', completedAt: HOST_TEST_NOW + 1 },
      { turnScope: AGENT_JOURNAL_THREAD_SCOPE, lifecycle: true }
    )
    events.publish()
    await rig.host.flushStreamedEvents(CHAT)

    const attachmentPath = async () => {
      const row = await (await rig.host.journalReads(CHAT)).item(agentJournalItemKey(reply))
      return row?.body.kind === 'message'
        ? nativeChatAttachmentPaths(
            row.body.blocks.map((block) => (block.type === 'text' ? block.text : '')).join('\n')
          )[0]
        : undefined
    }
    await eventually(async () =>
      expect(await attachmentPath()).toContain('agent-session-attachments')
    )
    await unlink(archive)
    await rig.crashRestartHostFromDisk()
    await install()
    const path = (await attachmentPath())!
    expect(basename(path)).toBe('release notes.zip')

    const dispatcher = new RpcDispatcher({
      runtime,
      methods: STRUCTURED_AGENT_SESSION_ATTACHMENT_METHODS
    })
    const read = (botId: string, params: unknown) =>
      dispatcher.dispatch(
        { id: 'zip-read', authToken: '', method: 'agentSessionAttachment.readTextChunk', params },
        {
          callerScope: { kind: 'bot-share', accountId: 'fixture-account', botId },
          pairedDeviceId: 'fixture-phone',
          clientKind: 'mobile',
          clientCapabilities: [STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY]
        }
      )
    const downloaded: Buffer[] = []
    for await (const range of attachmentBase64Ranges(
      async (request) => {
        const response = await read(bot.id, request)
        expect(response.ok).toBe(true)
        return attachmentTextChunkSchema.parse(response.ok ? response.result : undefined)
      },
      path,
      256 * 1024 * 1024
    )) {
      downloaded.push(Buffer.from(range.base64, 'base64'))
    }
    expect(Buffer.concat(downloaded).equals(ZIP)).toBe(true)
    expect(await read('unrelated-bot', { path, offset: 0, length: ZIP.length })).toMatchObject({
      ok: false,
      error: { code: 'not_found' }
    })
  } finally {
    stopAgentSessionAttachments()
    setStructuredAgentSessionHost(null)
    await rig.dispose()
  }
})

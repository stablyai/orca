import { constants } from 'node:fs'
import { link, mkdir, readdir, rename, symlink, unlink, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { expect, it, vi } from 'vitest'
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
import * as localRegularFileRead from '../filesystem/local-file-io/local-regular-file-read'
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
import { StructuredAgentSessionTurnCompletionFeed } from '../native-chat/agent-session-wire/observations/structured-agent-session-turn-completion-feed'
import type { StructuredAgentSessionStatusState } from '../native-chat/agent-session-wire/observations/structured-agent-session-status-journal-projection'
import { subscribeTurnContextFeeds } from '../runtime/agent-session/installation/structured-agent-session-turn-context-feeds'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { RpcDispatcher } from '../runtime/rpc/dispatcher'
import { STRUCTURED_AGENT_SESSION_ATTACHMENT_METHODS } from '../runtime/rpc/methods/structured-sessions/attachments/structured-agent-session-attachments'
import { structuredAgentSessionConversationFence } from '../native-chat/agent-session-wire/host/structured-agent-session-provider-child'
import { recordBotHomeZipFailure } from './bot-home-turn-zip-notice'
import { readConfinedBotHomeZip } from './bot-home-turn-zip-read'
import { botSessionHooks } from './bot-turn-ended'
import { makeTestBot } from './bot.test-fixture'

const ZIP = Buffer.from(
  'UEsDBBQAAAAAALuyk10he8KbJAAAACQAAAANAAAAc3ludGhldGljLnR4dFN5bnRoZXRpYyBaSVAgZm9yIE9yY2EgaXNzdWUgNzQzNzAuClBLAQIUAxQAAAAAALuyk10he8KbJAAAACQAAAANAAAAAAAAAAAAAACAAQAAAABzeW50aGV0aWMudHh0UEsFBgAAAAABAAEAOwAAAE8AAAAAAA==',
  'base64'
)

async function createBotHomeZipHarness(options?: {
  registeredHome?: (root: string, realHome: string) => Promise<string>
  subscribe?: boolean
}) {
  const bot = makeTestBot({ chatSessionId: CHAT, agent: 'claude' })
  const workspaceId = folderWorkspaceKey(bot.folderWorkspaceId)
  const rig = await createQueuedMessageTestRig({
    agent: 'claude',
    location: { workspaceId, workspaceKind: 'folder', executionHostId: 'local', wslDistro: null }
  })
  const realHome = join(rig.root, 'bot-home')
  await mkdir(realHome)
  const registeredHome = options?.registeredHome
    ? await options.registeredHome(rig.root, realHome)
    : realHome
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: synthetic bot and workspace routing; the journal, guards and read methods are real.
  const runtime = {
    bots: { list: () => [bot], enabled: () => true },
    resolveRuntimeFileTarget: async () => ({
      worktree: { path: registeredHome },
      executionHostId: 'local'
    }),
    getRuntimeId: () => 'zip-test-host',
    ensureStructuredAgentSessionHost: async () => rig.host
  } as unknown as OrcaRuntimeService
  const hooks = botSessionHooks(runtime)
  const install = async (subscribe = options?.subscribe !== false) => {
    setStructuredAgentSessionHost(rig.host)
    installAgentSessionAttachments({
      stateDirectory: rig.root,
      store: rig.store,
      journalDatabase: await openTestAgentSessionDatabase(rig.root),
      logger: rig.host.deps.logger
    })
    if (subscribe) {
      subscribeTurnContextFeeds(
        rig.host,
        { turnReplied: hooks.turnReplied, turnRestored: hooks.turnRestored },
        async () => {}
      )
    }
  }
  let turnSeq = 0
  const completeTurnWithText = async (text: string, outcome: 'success' | null = 'success') => {
    turnSeq += 1
    const turnId = `zip-turn-${turnSeq}`
    const requestId = await rig.workingSend({ personsMessage: true })
    await rig.host.settleLateDispatch({
      sessionId: CHAT,
      clientMessageId: requestId,
      providerIdentity: {
        provider: 'claude',
        sessionId: HOST_TEST_THREAD,
        uuid: `zip-prompt-${turnSeq}`
      }
    })
    const turn = { provider: 'claude' as const, sessionId: HOST_TEST_THREAD, uuid: turnId }
    const reply = { ...turn, uuid: `zip-reply-${turnSeq}` }
    const turnBody = {
      kind: 'turn' as const,
      turnId,
      userItemId: agentJournalSubmissionKey(requestId),
      startedAt: HOST_TEST_NOW + turnSeq * 10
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
        blocks: [{ type: 'text', text }]
      },
      { turnScope: { kind: 'turn', turnItemId: agentJournalItemKey(turn) } }
    )
    events.appendItem(
      turn,
      {
        ...turnBody,
        state: 'completed',
        ...(outcome === null ? {} : { outcome }),
        completedAt: HOST_TEST_NOW + turnSeq * 10 + 1
      },
      { turnScope: AGENT_JOURNAL_THREAD_SCOPE, lifecycle: true }
    )
    events.publish()
    await rig.host.flushStreamedEvents(CHAT)
    return { turnItemId: agentJournalItemKey(turn), replyItemId: agentJournalItemKey(reply) }
  }
  const completeTurnWithPath = (zipPath: string, outcome: 'success' | null = 'success') =>
    completeTurnWithText(`Here is the ZIP.\n\n${formatNativeChatFileReference(zipPath)}`, outcome)
  const attachmentPath = async (replyItemId: string) => {
    const row = await (await rig.host.journalReads(CHAT)).item(replyItemId)
    return row?.body.kind === 'message'
      ? nativeChatAttachmentPaths(
          row.body.blocks.map((block) => (block.type === 'text' ? block.text : '')).join('\n')
        )[0]
      : undefined
  }
  const pendingNoticeRow = async (replyItemId: string) =>
    (await rig.host.journalReads(CHAT)).item(
      agentJournalItemKey({
        provider: 'orca',
        clientMessageId: `bot-home-zip-pending:${replyItemId}`
      })
    )
  const failureNoticeRow = async (replyItemId: string) =>
    (await rig.host.journalReads(CHAT)).item(
      agentJournalItemKey({
        provider: 'orca',
        clientMessageId: `bot-home-zip-failed:${replyItemId}`
      })
    )
  const failureNotice = async (replyItemId: string) => {
    const row = await failureNoticeRow(replyItemId)
    return row?.body.kind === 'status' ? row.body.text : undefined
  }
  const storedEntries = () => readdir(join(rig.root, 'agent-session-attachments')).catch(() => [])
  const downloadBytes = async (botId: string, path: string) => {
    const dispatcher = new RpcDispatcher({
      runtime,
      methods: STRUCTURED_AGENT_SESSION_ATTACHMENT_METHODS
    })
    const read = (callerBotId: string, params: unknown) =>
      dispatcher.dispatch(
        { id: 'zip-read', authToken: '', method: 'agentSessionAttachment.readTextChunk', params },
        {
          callerScope: { kind: 'bot-share', accountId: 'fixture-account', botId: callerBotId },
          pairedDeviceId: 'fixture-phone',
          clientKind: 'mobile',
          clientCapabilities: [STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY]
        }
      )
    const downloaded: Buffer[] = []
    for await (const range of attachmentBase64Ranges(
      async (request) => {
        const response = await read(botId, request)
        expect(response.ok).toBe(true)
        return attachmentTextChunkSchema.parse(response.ok ? response.result : undefined)
      },
      path,
      256 * 1024 * 1024
    )) {
      downloaded.push(Buffer.from(range.base64, 'base64'))
    }
    return { bytes: Buffer.concat(downloaded), read }
  }
  const dispose = async () => {
    stopAgentSessionAttachments()
    setStructuredAgentSessionHost(null)
    await rig.dispose()
  }
  return {
    bot,
    rig,
    realHome,
    registeredHome,
    install,
    completeTurnWithPath,
    completeTurnWithText,
    attachmentPath,
    pendingNoticeRow,
    failureNotice,
    failureNoticeRow,
    storedEntries,
    downloadBytes,
    dispose
  }
}

it('delivers the final Home ZIP by its original name and bytes only to a caller with chat access', async () => {
  const harness = await createBotHomeZipHarness()
  const nested = join(harness.realHome, 'releases')
  const archive = join(nested, 'release notes.zip')
  await mkdir(nested)
  await writeFile(archive, ZIP)
  try {
    await harness.install()
    await harness.rig.host.setSessionTabVisibility(CHAT, true)
    const { replyItemId } = await harness.completeTurnWithPath(archive)

    await eventually(async () =>
      expect(await harness.attachmentPath(replyItemId)).toContain('agent-session-attachments')
    )
    await unlink(archive)
    await harness.rig.crashRestartHostFromDisk()
    await harness.install()
    const path = (await harness.attachmentPath(replyItemId))!
    expect(basename(path)).toBe('release notes.zip')

    const { bytes, read } = await harness.downloadBytes(harness.bot.id, path)
    expect(bytes.equals(ZIP)).toBe(true)
    expect(await read('unrelated-bot', { path, offset: 0, length: ZIP.length })).toMatchObject({
      ok: false,
      error: { code: 'not_found' }
    })
  } finally {
    await harness.dispose()
  }
})

it('rejects hard-linked outside ZIPs before storing bytes and records a failure notice', async () => {
  const harness = await createBotHomeZipHarness()
  const outside = join(harness.rig.root, 'outside-secret.zip')
  const hardlink = join(harness.realHome, 'leak.zip')
  await writeFile(outside, ZIP)
  await link(outside, hardlink)
  try {
    await harness.install()
    await harness.rig.host.setSessionTabVisibility(CHAT, true)
    const { replyItemId } = await harness.completeTurnWithPath(hardlink)

    await eventually(async () =>
      expect(await harness.failureNotice(replyItemId)).toBe(
        'Could not attach leak.zip to this chat.'
      )
    )
    expect(await harness.attachmentPath(replyItemId)).toBe(hardlink)
    expect(await harness.storedEntries()).toEqual([])
  } finally {
    await harness.dispose()
  }
})

it.skipIf(process.platform === 'win32')(
  'rejects no-follow symlink opens, internal workspace symlinks, and symlinked parent directories before reading bytes',
  async () => {
    const harness = await createBotHomeZipHarness()
    const outsideDir = join(harness.rig.root, 'outside-dir')
    const outside = join(outsideDir, 'outside-secret.zip')
    const symlinkPath = join(harness.realHome, 'link.zip')
    const symlinkParent = join(harness.realHome, 'escaped')
    const internalTarget = join(harness.realHome, 'internal-target.zip')
    const internalSymlink = join(harness.realHome, 'internal-link.zip')
    await mkdir(outsideDir)
    await writeFile(outside, ZIP)
    await writeFile(internalTarget, ZIP)
    await symlink(outside, symlinkPath)
    await symlink(outsideDir, symlinkParent, 'dir')
    await symlink(internalTarget, internalSymlink)
    try {
      if (typeof constants.O_NOFOLLOW === 'number') {
        await expect(
          localRegularFileRead.openLocalRegularFile(symlinkPath, { noFollow: true })
        ).rejects.toMatchObject({
          code: 'ELOOP'
        })
      }
      await harness.install()
      await harness.rig.host.setSessionTabVisibility(CHAT, true)
      const escapedZip = join(symlinkParent, 'outside-secret.zip')
      const { replyItemId } = await harness.completeTurnWithPath(escapedZip)
      await eventually(async () =>
        expect(await harness.failureNotice(replyItemId)).toBe(
          'Could not attach outside-secret.zip to this chat.'
        )
      )
      expect(await harness.attachmentPath(replyItemId)).toBe(escapedZip)

      const internalTurn = await harness.completeTurnWithPath(internalSymlink)
      await eventually(async () =>
        expect(await harness.failureNotice(internalTurn.replyItemId)).toBe(
          'Could not attach internal-link.zip to this chat.'
        )
      )
      expect(await harness.attachmentPath(internalTurn.replyItemId)).toBe(internalSymlink)
      expect(await harness.storedEntries()).toEqual([])
    } finally {
      await harness.dispose()
    }
  }
)

it.skipIf(process.platform === 'win32')(
  'attaches a ZIP by canonical workspace path when the workspace root is a symlink without accepting outside aliases',
  async () => {
    const harness = await createBotHomeZipHarness({
      registeredHome: async (root, realHome) => {
        const alias = join(root, 'bot-home-alias')
        await symlink(realHome, alias, 'dir')
        return alias
      }
    })
    const archive = join(harness.realHome, 'release notes.zip')
    const outsideAlias = join(harness.rig.root, 'unrelated-alias')
    await writeFile(archive, ZIP)
    await symlink(harness.realHome, outsideAlias, 'dir')
    try {
      await harness.install()
      await harness.rig.host.setSessionTabVisibility(CHAT, true)

      const outsideArchive = join(outsideAlias, 'release notes.zip')
      const outsideTurn = await harness.completeTurnWithPath(outsideArchive)
      await eventually(async () =>
        expect(await harness.failureNotice(outsideTurn.replyItemId)).toBe(
          'Could not attach release notes.zip to this chat.'
        )
      )
      expect(await harness.attachmentPath(outsideTurn.replyItemId)).toBe(outsideArchive)

      const canonicalTurn = await harness.completeTurnWithPath(archive)
      await eventually(async () =>
        expect(await harness.attachmentPath(canonicalTurn.replyItemId)).toContain(
          'agent-session-attachments'
        )
      )
      const path = (await harness.attachmentPath(canonicalTurn.replyItemId))!
      const { bytes } = await harness.downloadBytes(harness.bot.id, path)
      expect(bytes.equals(ZIP)).toBe(true)
    } finally {
      await harness.dispose()
    }
  }
)

it('leaves historical replies without recorded delivery intent untouched on reopen', async () => {
  const harness = await createBotHomeZipHarness({ subscribe: false })
  const archive = join(harness.realHome, 'release notes.zip')
  const replacement = Buffer.from('replaced-secret-zip-bytes')
  await writeFile(archive, ZIP)
  try {
    // Turn completes and persists without initiating ZIP delivery (simulates a pre-upgrade reply).
    await harness.install(false)
    await harness.rig.host.setSessionTabVisibility(CHAT, true)
    const { replyItemId } = await harness.completeTurnWithPath(archive)
    expect(await harness.attachmentPath(replyItemId)).toBe(archive)
    await writeFile(archive, replacement)

    await harness.rig.crashRestartHostFromDisk()
    await harness.install(true)
    const reopened = await harness.rig.host.history({ sessionId: CHAT, direction: 'tail' })
    expect(reopened.ok).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 100))

    expect(await harness.failureNotice(replyItemId)).toBeUndefined()
    expect(await harness.pendingNoticeRow(replyItemId)).toBeNull()
    expect(await harness.attachmentPath(replyItemId)).toBe(archive)
    expect(await harness.storedEntries()).toEqual([])

    // A second restart also writes nothing and leaves the historical reference intact.
    await harness.rig.crashRestartHostFromDisk()
    await harness.install(true)
    const reopenedAgain = await harness.rig.host.history({
      sessionId: CHAT,
      direction: 'tail',
      limit: 50
    })
    expect(reopenedAgain.ok).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(await harness.failureNotice(replyItemId)).toBeUndefined()
    expect(await harness.pendingNoticeRow(replyItemId)).toBeNull()
    expect(await harness.attachmentPath(replyItemId)).toBe(archive)
  } finally {
    await harness.dispose()
  }
})

function pauseNextOpen() {
  const baseOpen = localRegularFileRead.openLocalRegularFile
  let release: (() => void) | undefined
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const spy = vi
    .spyOn(localRegularFileRead, 'openLocalRegularFile')
    .mockImplementationOnce(async (filePath, options) => {
      await gate
      return baseOpen(filePath, options)
    })
  return {
    restore: () => spy.mockRestore(),
    release: () => release?.()
  }
}

it('recovers an interrupted older turn with recorded delivery intent across more than 8 later turns while preserving existing live failure notices', async () => {
  const harness = await createBotHomeZipHarness({ subscribe: false })
  const firstArchive = join(harness.realHome, 'first.zip')
  const outside = join(harness.rig.root, 'outside-secret.zip')
  const hardlink = join(harness.realHome, 'leak.zip')
  await Promise.all([writeFile(firstArchive, ZIP), writeFile(outside, ZIP)])
  await link(outside, hardlink)
  let paused: ReturnType<typeof pauseNextOpen> | undefined
  try {
    await harness.install(true)
    await harness.rig.host.setSessionTabVisibility(CHAT, true)
    const liveFailedTurn = await harness.completeTurnWithPath(hardlink)
    await eventually(async () =>
      expect(await harness.failureNotice(liveFailedTurn.replyItemId)).toBe(
        'Could not attach leak.zip to this chat.'
      )
    )
    paused = pauseNextOpen()
    const interruptedTurn = await harness.completeTurnWithPath(firstArchive)
    await eventually(async () =>
      expect(await harness.pendingNoticeRow(interruptedTurn.replyItemId)).not.toBeNull()
    )
    for (let i = 1; i <= 9; i += 1) {
      await harness.completeTurnWithText(`Follow-up summary ${i} without any archive.`)
    }
    expect(await harness.attachmentPath(interruptedTurn.replyItemId)).toBe(firstArchive)
    await harness.rig.crashRestartHostFromDisk()
    paused.restore()
    await harness.install(true)
    expect(
      (await harness.rig.host.history({ sessionId: CHAT, direction: 'tail', limit: 50 })).ok
    ).toBe(true)
    await eventually(async () =>
      expect(await harness.attachmentPath(interruptedTurn.replyItemId)).toContain(
        'agent-session-attachments'
      )
    )
    const { bytes } = await harness.downloadBytes(
      harness.bot.id,
      (await harness.attachmentPath(interruptedTurn.replyItemId))!
    )
    expect(bytes.equals(ZIP)).toBe(true)
    await eventually(async () =>
      expect(await harness.pendingNoticeRow(interruptedTurn.replyItemId)).toBeNull()
    )
    expect(await harness.failureNotice(interruptedTurn.replyItemId)).toBeUndefined()
    expect(await harness.failureNotice(liveFailedTurn.replyItemId)).toBe(
      'Could not attach leak.zip to this chat.'
    )
    await harness.rig.crashRestartHostFromDisk()
    await harness.install(true)
    await harness.rig.host.history({ sessionId: CHAT, direction: 'tail', limit: 50 })
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(await harness.pendingNoticeRow(interruptedTurn.replyItemId)).toBeNull()
    expect(await harness.failureNotice(liveFailedTurn.replyItemId)).toBe(
      'Could not attach leak.zip to this chat.'
    )
  } finally {
    paused?.release()
    paused?.restore()
    await harness.dispose()
  }
})

it('records one failure notice and clears pending intent when an interrupted ZIP is missing on restart', async () => {
  const harness = await createBotHomeZipHarness({ subscribe: false })
  const archive = join(harness.realHome, 'vanished.zip')
  await writeFile(archive, ZIP)
  let paused: ReturnType<typeof pauseNextOpen> | undefined
  try {
    await harness.install(true)
    await harness.rig.host.setSessionTabVisibility(CHAT, true)
    paused = pauseNextOpen()
    const { replyItemId } = await harness.completeTurnWithPath(archive)
    await eventually(async () => expect(await harness.pendingNoticeRow(replyItemId)).not.toBeNull())
    await unlink(archive)
    expect(await harness.attachmentPath(replyItemId)).toBe(archive)
    await harness.rig.crashRestartHostFromDisk()
    paused.restore()
    await harness.install(true)
    await harness.rig.host.history({ sessionId: CHAT, direction: 'tail', limit: 50 })
    await eventually(async () =>
      expect(await harness.failureNotice(replyItemId)).toBe(
        'Could not attach vanished.zip to this chat.'
      )
    )
    await eventually(async () => expect(await harness.pendingNoticeRow(replyItemId)).toBeNull())
    await harness.rig.crashRestartHostFromDisk()
    await harness.install(true)
    const page = await harness.rig.host.history({ sessionId: CHAT, direction: 'tail', limit: 50 })
    expect(page.ok).toBe(true)
    expect(
      (page.ok ? page.page.items : []).filter(
        (item) =>
          item.body.kind === 'status' &&
          item.body.text === 'Could not attach vanished.zip to this chat.'
      )
    ).toHaveLength(1)
  } finally {
    paused?.release()
    paused?.restore()
    await harness.dispose()
  }
})

it('skips ZIP capture and records no notices when a completed turn omits its outcome', async () => {
  const harness = await createBotHomeZipHarness()
  const archive = join(harness.realHome, 'unknown-outcome.zip')
  await writeFile(archive, ZIP)
  try {
    await harness.install()
    await harness.rig.host.setSessionTabVisibility(CHAT, true)
    const { replyItemId } = await harness.completeTurnWithPath(archive, null)
    await new Promise((resolve) => setTimeout(resolve, 100))

    expect(await harness.attachmentPath(replyItemId)).toBe(archive)
    expect(await harness.pendingNoticeRow(replyItemId)).toBeNull()
    expect(await harness.failureNotice(replyItemId)).toBeUndefined()
    expect(await harness.storedEntries()).toEqual([])
  } finally {
    await harness.dispose()
  }
})

it('turns rejected post-read handle stat and close into a single visible failure without restart', async () => {
  const harness = await createBotHomeZipHarness()
  const archive = join(harness.realHome, 'release notes.zip')
  await writeFile(archive, ZIP)
  const realOpen = localRegularFileRead.openLocalRegularFile
  let failMode: 'stat' | 'close' = 'stat'
  const openSpy = vi
    .spyOn(localRegularFileRead, 'openLocalRegularFile')
    .mockImplementation(async (filePath, options) => {
      const opened = await realOpen(filePath, options)
      const wrappedHandle = new Proxy(opened.handle, {
        get(target, prop, receiver) {
          if (prop === 'stat' && failMode === 'stat') {
            return () => Promise.reject(new Error('EIO on post-read stat'))
          }
          if (prop === 'close' && failMode === 'close') {
            return async () => {
              await target.close()
              throw new Error('EIO on close')
            }
          }
          const value = Reflect.get(target, prop, receiver)
          return typeof value === 'function' ? value.bind(target) : value
        }
      })
      return { handle: wrappedHandle, stats: opened.stats }
    })
  try {
    await harness.install()
    await harness.rig.host.setSessionTabVisibility(CHAT, true)

    failMode = 'stat'
    const statTurn = await harness.completeTurnWithPath(archive)
    await eventually(async () =>
      expect(await harness.failureNotice(statTurn.replyItemId)).toBe(
        'Could not attach release notes.zip to this chat.'
      )
    )
    expect(await harness.attachmentPath(statTurn.replyItemId)).toBe(archive)

    failMode = 'close'
    const closeTurn = await harness.completeTurnWithPath(archive)
    await eventually(async () =>
      expect(await harness.failureNotice(closeTurn.replyItemId)).toBe(
        'Could not attach release notes.zip to this chat.'
      )
    )
    expect(await harness.attachmentPath(closeTurn.replyItemId)).toBe(archive)

    // Re-running on an already-recorded failure keeps exactly one notice per reply.
    const page = await harness.rig.host.history({ sessionId: CHAT, direction: 'tail', limit: 50 })
    expect(page.ok).toBe(true)
    const notices = (page.ok ? page.page.items : []).filter(
      (item) =>
        item.body.kind === 'status' &&
        item.body.text === 'Could not attach release notes.zip to this chat.'
    )
    expect(notices).toHaveLength(2)
    expect(await harness.storedEntries()).toEqual([])
  } finally {
    openSpy.mockRestore()
    await harness.dispose()
  }
})

it.skipIf(process.platform === 'win32')(
  'rejects a parent-directory swap before open or during read even when the opened file metadata stays unchanged',
  async () => {
    const harness = await createBotHomeZipHarness()
    const releasesDir = join(harness.realHome, 'releases')
    const movedDir = join(harness.realHome, 'releases-moved')
    const outsideDir = join(harness.rig.root, 'outside-dir')
    const archive = join(releasesDir, 'release.zip')
    const outsideArchive = join(outsideDir, 'release.zip')
    await mkdir(releasesDir)
    await mkdir(outsideDir)
    await writeFile(archive, ZIP)
    await writeFile(outsideArchive, ZIP)

    const runtime = {
      bots: { list: () => [harness.bot], enabled: () => true },
      resolveRuntimeFileTarget: async () => ({
        worktree: { path: harness.realHome },
        executionHostId: 'local' as const
      })
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test runtime providing only the fields readConfinedBotHomeZip accesses.
    } as unknown as Pick<OrcaRuntimeService, 'bots' | 'resolveRuntimeFileTarget'>

    // 1. Parent-directory swap during read leaves the opened handle's inode/size/mtime/ctime/nlink unchanged.
    const realOpen = localRegularFileRead.openLocalRegularFile
    let swapped = false
    const openSpy = vi
      .spyOn(localRegularFileRead, 'openLocalRegularFile')
      .mockImplementation(async (filePath, options) => {
        const opened = await realOpen(filePath, options)
        const wrappedHandle = new Proxy(opened.handle, {
          get(target, prop, receiver) {
            if (prop === 'read') {
              return async (...args: Parameters<typeof target.read>) => {
                if (!swapped) {
                  swapped = true
                  await rename(releasesDir, movedDir)
                  await symlink(outsideDir, releasesDir, 'dir')
                }
                return target.read(...args)
              }
            }
            const value = Reflect.get(target, prop, receiver)
            return typeof value === 'function' ? value.bind(target) : value
          }
        })
        return { handle: wrappedHandle, stats: opened.stats }
      })
    try {
      const duringRead = await readConfinedBotHomeZip(runtime, harness.bot, archive)
      expect(duringRead).toEqual({ ok: false, reason: 'failed' })
      expect(swapped).toBe(true)
    } finally {
      openSpy.mockRestore()
    }

    // Reset directory layout for pre-open swap test.
    await unlink(releasesDir)
    await rename(movedDir, releasesDir)

    // 2. Parent-directory swap right after initial confinement, before openConfinedZipNoFollow runs.
    let resolveCalls = 0
    let swapPromise: Promise<void> | undefined
    const swapBeforeOpenRuntime = {
      bots: { list: () => [harness.bot], enabled: () => true },
      resolveRuntimeFileTarget: async () => {
        resolveCalls += 1
        if (resolveCalls === 2) {
          // Schedule swap on the microtask right after confineBotShareFolderRead finishes.
          queueMicrotask(() => {
            swapPromise = rename(releasesDir, movedDir).then(() =>
              symlink(outsideDir, releasesDir, 'dir')
            )
          })
        }
        return { worktree: { path: harness.realHome }, executionHostId: 'local' as const }
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test runtime providing only the fields readConfinedBotHomeZip accesses.
    } as unknown as Pick<OrcaRuntimeService, 'bots' | 'resolveRuntimeFileTarget'>
    try {
      const preOpen = await readConfinedBotHomeZip(swapBeforeOpenRuntime, harness.bot, archive)
      expect(preOpen).toEqual({ ok: false, reason: 'failed' })
    } finally {
      await swapPromise?.catch(() => undefined)
      await harness.dispose()
    }
  }
)

it('skips recording a ZIP failure notice if /clear or epoch-replace lands between lookup and journal write', async () => {
  const runRace = async (
    name: string,
    enqueue: (
      journal: Awaited<
        ReturnType<
          Awaited<ReturnType<typeof createBotHomeZipHarness>>['rig']['host']['conversation']
        >
      >['journal'],
      fence: number
    ) => Promise<unknown>
  ) => {
    const harness = await createBotHomeZipHarness({ subscribe: false })
    const archive = join(harness.realHome, name)
    await writeFile(archive, ZIP)
    try {
      await harness.install(false)
      await harness.rig.host.setSessionTabVisibility(CHAT, true)
      const { turnItemId, replyItemId } = await harness.completeTurnWithPath(archive)
      const { journal } = await harness.rig.host.conversation(CHAT)
      const reply = (await journal.reads.item(replyItemId))!
      const epoch = journal.cursor().epoch
      const fence = structuredAgentSessionConversationFence(harness.rig.host.deps.store, CHAT)
      const realItem = journal.reads.item.bind(journal.reads)
      let racePromise: Promise<unknown> | undefined
      const spy = vi.spyOn(journal.reads, 'item').mockImplementationOnce(async (id) => {
        const row = await realItem(id)
        racePromise = enqueue(journal, fence)
        return row
      })
      try {
        await recordBotHomeZipFailure(
          harness.rig.host,
          journal,
          epoch,
          CHAT,
          replyItemId,
          { kind: 'turn', turnItemId },
          archive,
          'failed',
          reply.sequence
        )
        await racePromise
      } finally {
        spy.mockRestore()
      }
      expect(await harness.failureNotice(replyItemId)).toBeUndefined()
      return {
        journal,
        reply,
        epoch,
        floor: await journal.reads.contextFloor(),
        history: await harness.rig.host.history({ sessionId: CHAT, direction: 'tail', limit: 50 })
      }
    } finally {
      await harness.dispose()
    }
  }

  const cleared = await runRace('cleared.zip', (journal, fence) =>
    journal.write({
      kind: 'context-clear',
      boundary: {
        operationId: 'clear-epoch-race',
        afterFence: fence,
        clearedAt: HOST_TEST_NOW + 1000
      }
    })
  )
  expect(cleared.floor!.sequence).toBeGreaterThan(cleared.reply.sequence)
  expect(cleared.history.ok).toBe(true)
  expect(
    (cleared.history.ok ? cleared.history.page.items : []).filter(
      (item) => item.body.kind === 'status' && item.body.text.includes('cleared.zip')
    )
  ).toEqual([])

  const replaced = await runRace('replaced.zip', (journal, fence) =>
    journal.write({
      kind: 'epoch-replace',
      reason: 'session_created',
      fence,
      items: [],
      providerHandle: { kind: 'claude', sessionId: `${HOST_TEST_THREAD}-replaced`, leafUuid: null }
    })
  )
  expect(replaced.journal.cursor().epoch).not.toBe(replaced.epoch)
})

it('invokes turnRestored only at historical/open boundaries and not on live prompt removal', async () => {
  const runningState = (pendingPromptIds: string[]) =>
    ({
      latestRequest: {
        kind: 'turn',
        id: 'live-turn-1',
        turnState: 'running',
        outcome: null
      },
      owesWork: false,
      pendingPromptIds,
      summary: { status: 'working' }
    }) as unknown as StructuredAgentSessionStatusState
  const withPrompt = runningState(['prompt-1'])
  const withoutPrompt = runningState([])

  const feed = new StructuredAgentSessionTurnCompletionFeed({
    sessions: new Map([['chat', { params: { location: { kind: 'local' } } }]]) as never,
    now: () => 10,
    readStatusState: async () => withoutPrompt,
    readChildWork: () => undefined
  })
  const turnRestored = vi.fn()
  subscribeTurnContextFeeds(
    {
      subscribeTurnCompletions: (subscriber) => feed.subscribe(subscriber),
      journalReads: async () => {
        throw new Error('unused')
      }
    },
    { turnRestored },
    async () => {}
  )

  // Initial open/baseline boundary triggers restoration.
  feed.observeProjection('chat', { epoch: 'e', sequence: 1, state: withPrompt })
  await eventually(() => expect(turnRestored).toHaveBeenCalledTimes(1))
  turnRestored.mockClear()

  // Live prompt removal while the turn is running must NOT trigger restoration.
  feed.observeProjection('chat', { epoch: 'e', sequence: 2, state: withoutPrompt })
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(turnRestored).not.toHaveBeenCalled()

  // Explicit historical restore boundary triggers restoration again.
  feed.observeProjection(
    'chat',
    { epoch: 'e', sequence: 3, state: withoutPrompt },
    { historical: true }
  )
  await eventually(() => expect(turnRestored).toHaveBeenCalledTimes(1))
})

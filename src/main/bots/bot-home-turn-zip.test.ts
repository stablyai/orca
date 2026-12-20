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
  let liveRepliedEnabled = true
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
        {
          turnReplied: (sessionId, turnId) => {
            if (liveRepliedEnabled) {
              hooks.turnReplied(sessionId, turnId)
            }
          },
          turnRestored: hooks.turnRestored
        },
        async () => {}
      )
    }
  }
  let turnSeq = 0
  const completeTurnWithText = async (text: string) => {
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
        outcome: 'success',
        completedAt: HOST_TEST_NOW + turnSeq * 10 + 1
      },
      { turnScope: AGENT_JOURNAL_THREAD_SCOPE, lifecycle: true }
    )
    events.publish()
    await rig.host.flushStreamedEvents(CHAT)
    return { turnItemId: agentJournalItemKey(turn), replyItemId: agentJournalItemKey(reply) }
  }
  const completeTurnWithPath = (zipPath: string) =>
    completeTurnWithText(`Here is the ZIP.\n\n${formatNativeChatFileReference(zipPath)}`)
  const attachmentPath = async (replyItemId: string) => {
    const row = await (await rig.host.journalReads(CHAT)).item(replyItemId)
    return row?.body.kind === 'message'
      ? nativeChatAttachmentPaths(
          row.body.blocks.map((block) => (block.type === 'text' ? block.text : '')).join('\n')
        )[0]
      : undefined
  }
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
    setLiveRepliedEnabled: (enabled: boolean) => {
      liveRepliedEnabled = enabled
    },
    completeTurnWithPath,
    completeTurnWithText,
    attachmentPath,
    failureNotice,
    failureNoticeRow,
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
    const storedEntries = await readdir(join(harness.rig.root, 'agent-session-attachments')).catch(
      () => []
    )
    expect(storedEntries).toEqual([])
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
      const storedEntries = await readdir(
        join(harness.rig.root, 'agent-session-attachments')
      ).catch(() => [])
      expect(storedEntries).toEqual([])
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

it('fails closed on restart without rereading a replaced ZIP and avoids duplicate notices across restarts', async () => {
  const harness = await createBotHomeZipHarness({ subscribe: false })
  const archive = join(harness.realHome, 'release notes.zip')
  const replacement = Buffer.from('replaced-secret-zip-bytes')
  await writeFile(archive, ZIP)
  try {
    // Turn completes and persists, then the host stops before capture runs and the file is replaced on disk.
    await harness.install(false)
    await harness.rig.host.setSessionTabVisibility(CHAT, true)
    const { turnItemId, replyItemId } = await harness.completeTurnWithPath(archive)
    expect(await harness.attachmentPath(replyItemId)).toBe(archive)
    await writeFile(archive, replacement)

    await harness.rig.crashRestartHostFromDisk()
    await harness.install(true)
    const reopened = await harness.rig.host.history({ sessionId: CHAT, direction: 'tail' })
    expect(reopened.ok).toBe(true)

    const expectedText =
      'Could not attach release notes.zip to this chat because delivery was interrupted before it finished.'
    await eventually(async () =>
      expect(await harness.failureNotice(replyItemId)).toBe(expectedText)
    )
    expect((await harness.failureNoticeRow(replyItemId))?.turnScope).toEqual({
      kind: 'turn',
      turnItemId
    })
    expect(await harness.attachmentPath(replyItemId)).toBe(archive)
    const storedEntries = await readdir(join(harness.rig.root, 'agent-session-attachments')).catch(
      () => []
    )
    expect(storedEntries).toEqual([])

    // A second restart must not duplicate the interrupted notice or reread the replacement file.
    await harness.rig.crashRestartHostFromDisk()
    await harness.install(true)
    const reopenedAgain = await harness.rig.host.history({
      sessionId: CHAT,
      direction: 'tail',
      limit: 50
    })
    expect(reopenedAgain.ok).toBe(true)
    const notices = (reopenedAgain.ok ? reopenedAgain.page.items : []).filter(
      (item) => item.body.kind === 'status' && item.body.text === expectedText
    )
    expect(notices).toHaveLength(1)
    expect(await harness.attachmentPath(replyItemId)).toBe(archive)
  } finally {
    await harness.dispose()
  }
})

it('flags an earlier interrupted ZIP after a later turn without rereading disk or overwriting existing live failure notices on restart', async () => {
  const harness = await createBotHomeZipHarness({ subscribe: false })
  const firstArchive = join(harness.realHome, 'first.zip')
  const outside = join(harness.rig.root, 'outside-secret.zip')
  const hardlink = join(harness.realHome, 'leak.zip')
  await writeFile(firstArchive, ZIP)
  await writeFile(outside, ZIP)
  await link(outside, hardlink)
  try {
    // Turn 1 finishes with a live failure notice (hard-linked ZIP), Turn 2 is interrupted before capture,
    // and Turn 3 completes after Turn 2 so Turn 3 is latestRequest on reopen.
    await harness.install(true)
    await harness.rig.host.setSessionTabVisibility(CHAT, true)
    const liveFailedTurn = await harness.completeTurnWithPath(hardlink)
    await eventually(async () =>
      expect(await harness.failureNotice(liveFailedTurn.replyItemId)).toBe(
        'Could not attach leak.zip to this chat.'
      )
    )

    harness.setLiveRepliedEnabled(false)
    const interruptedTurn = await harness.completeTurnWithPath(firstArchive)
    await harness.completeTurnWithText('Follow-up summary without any archive.')
    harness.setLiveRepliedEnabled(true)

    await harness.rig.crashRestartHostFromDisk()
    await harness.install(true)
    const reopened = await harness.rig.host.history({
      sessionId: CHAT,
      direction: 'tail',
      limit: 50
    })
    expect(reopened.ok).toBe(true)

    const interruptedText =
      'Could not attach first.zip to this chat because delivery was interrupted before it finished.'
    await eventually(async () =>
      expect(await harness.failureNotice(interruptedTurn.replyItemId)).toBe(interruptedText)
    )
    expect((await harness.failureNoticeRow(interruptedTurn.replyItemId))?.turnScope).toEqual({
      kind: 'turn',
      turnItemId: interruptedTurn.turnItemId
    })
    // Existing live failure notice is preserved verbatim without duplication.
    expect(await harness.failureNotice(liveFailedTurn.replyItemId)).toBe(
      'Could not attach leak.zip to this chat.'
    )
    expect(await harness.attachmentPath(interruptedTurn.replyItemId)).toBe(firstArchive)
    const storedEntries = await readdir(join(harness.rig.root, 'agent-session-attachments')).catch(
      () => []
    )
    expect(storedEntries).toEqual([])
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
    const storedEntries = await readdir(join(harness.rig.root, 'agent-session-attachments')).catch(
      () => []
    )
    expect(storedEntries).toEqual([])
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
    }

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
    }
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
  // 1. /clear divider lands between lookup and appendItem (cursor epoch stays unchanged, context floor advances).
  const clearHarness = await createBotHomeZipHarness({ subscribe: false })
  const clearArchive = join(clearHarness.realHome, 'cleared.zip')
  await writeFile(clearArchive, ZIP)
  try {
    await clearHarness.install(false)
    await clearHarness.rig.host.setSessionTabVisibility(CHAT, true)
    const { turnItemId, replyItemId } = await clearHarness.completeTurnWithPath(clearArchive)
    const { journal } = await clearHarness.rig.host.conversation(CHAT)
    const reply = await journal.reads.item(replyItemId)
    expect(reply).not.toBeNull()
    const epoch = journal.cursor().epoch
    const fence = structuredAgentSessionConversationFence(clearHarness.rig.host.deps.store, CHAT)

    const realItem = journal.reads.item.bind(journal.reads)
    let clearPromise: Promise<unknown> | undefined
    const itemSpy = vi.spyOn(journal.reads, 'item').mockImplementationOnce(async (itemId) => {
      const row = await realItem(itemId)
      clearPromise = journal.write({
        kind: 'context-clear',
        boundary: {
          operationId: 'clear-epoch-race',
          afterFence: fence,
          clearedAt: HOST_TEST_NOW + 1000
        }
      })
      return row
    })
    try {
      await recordBotHomeZipFailure(
        clearHarness.rig.host,
        journal,
        epoch,
        CHAT,
        replyItemId,
        { kind: 'turn', turnItemId },
        clearArchive,
        'failed',
        reply!.sequence
      )
      await clearPromise
    } finally {
      itemSpy.mockRestore()
    }

    const floor = await journal.reads.contextFloor()
    expect(floor).not.toBeNull()
    expect(floor!.sequence).toBeGreaterThan(reply!.sequence)
    expect(await clearHarness.failureNotice(replyItemId)).toBeUndefined()
    const history = await clearHarness.rig.host.history({
      sessionId: CHAT,
      direction: 'tail',
      limit: 50
    })
    expect(history.ok).toBe(true)
    const notices = (history.ok ? history.page.items : []).filter(
      (item) => item.body.kind === 'status' && item.body.text.includes('cleared.zip')
    )
    expect(notices).toEqual([])
  } finally {
    await clearHarness.dispose()
  }

  // 2. epoch-replace lands between lookup and appendItem (public context epoch advances).
  const replaceHarness = await createBotHomeZipHarness({ subscribe: false })
  const replaceArchive = join(replaceHarness.realHome, 'replaced.zip')
  await writeFile(replaceArchive, ZIP)
  try {
    await replaceHarness.install(false)
    await replaceHarness.rig.host.setSessionTabVisibility(CHAT, true)
    const { turnItemId, replyItemId } = await replaceHarness.completeTurnWithPath(replaceArchive)
    const { journal } = await replaceHarness.rig.host.conversation(CHAT)
    const reply = await journal.reads.item(replyItemId)
    expect(reply).not.toBeNull()
    const epoch = journal.cursor().epoch
    const fence = structuredAgentSessionConversationFence(replaceHarness.rig.host.deps.store, CHAT)

    const realItem = journal.reads.item.bind(journal.reads)
    let replacePromise: Promise<unknown> | undefined
    const itemSpy = vi.spyOn(journal.reads, 'item').mockImplementationOnce(async (itemId) => {
      const row = await realItem(itemId)
      replacePromise = journal.write({
        kind: 'epoch-replace',
        reason: 'session_created',
        fence,
        items: [],
        providerHandle: {
          kind: 'claude',
          sessionId: `${HOST_TEST_THREAD}-replaced`,
          leafUuid: null
        }
      })
      return row
    })
    try {
      await recordBotHomeZipFailure(
        replaceHarness.rig.host,
        journal,
        epoch,
        CHAT,
        replyItemId,
        { kind: 'turn', turnItemId },
        replaceArchive,
        'failed',
        reply!.sequence
      )
      await replacePromise
    } finally {
      itemSpy.mockRestore()
    }

    expect(journal.cursor().epoch).not.toBe(epoch)
    expect(await replaceHarness.failureNotice(replyItemId)).toBeUndefined()
  } finally {
    await replaceHarness.dispose()
  }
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

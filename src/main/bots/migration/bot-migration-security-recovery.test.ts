// @orca-isolated-worker -- Suite owns isolated SQL worker bundles per synthetic host directory.
import { createHash, randomUUID } from 'node:crypto'
import { chmodSync, lstatSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { encodeAgentSessionRecord } from '../../../shared/agent-session/lifecycle/records/agent-session-record-stored-form'
import { rewriteAttachmentPathsInJsonText } from '../../native-chat/agent-session-journal/journal-bot-migration-codec'
import { botMemoryEditorSave } from '../bot-memory-editor-save'
import { trackDispatchLinks } from '../bot-item-dispatch-link-refs'
import {
  coordinateBotMoveAbortOrRestore,
  coordinateBotMoveConfirm,
  coordinateBotMoveStage
} from '../../../shared/bots/bot-migration-coordinator'
import { withTestAgentSessionDatabase } from '../../runtime/agent-session/records/agent-session-record-store-persistence.test-fixture'
import {
  closeTestAgentSessionDatabase,
  openTestAgentSessionRecordStore
} from '../../runtime/agent-session/records/agent-session-record-store-test-harness'
import {
  makeTestAutomation,
  makeTestAutomationRun,
  makeTestBot,
  makeTestSessionRecord
} from './bot-migration-test-fixtures'
import { cleanupSyntheticHosts, createSyntheticHost } from './bot-migration-test-harness'
import { seedSourceBotData } from './bot-migration-test-seed'

installFakeAppEnvironment()

afterEach(cleanupSyntheticHosts)
afterAll(cleanupSyntheticHosts)

describe('Cross-computer bot migration security, quiescence, and collision handling', () => {
  it('rejects symlinks, credential files, setup scripts, and path traversals in bot home', async () => {
    const bot = makeTestBot({
      id: 'bot-unsafe',
      name: 'Unsafe Bot',
      folder: 'unsafe-bot',
      folderWorkspaceId: 'fw-home-unsafe'
    })
    const src = await createSyntheticHost({
      label: 'unsafe-src',
      installationId: '20000000-0000-4000-8000-000000000001',
      computerName: 'Src',
      accountUserId: 'acct-1',
      initialBots: [bot]
    })
    const homeDir = join(src.botsRoot, bot.folder)
    mkdirSync(homeDir, { recursive: true })
    writeFileSync(join(homeDir, 'SOUL.md'), '# Unsafe')
    writeFileSync(join(homeDir, '.env'), 'SECRET=123')
    writeFileSync(join(homeDir, 'bootstrap.sh'), '#!/bin/sh\necho hi')
    chmodSync(join(homeDir, 'bootstrap.sh'), 0o755)
    symlinkSync('/etc/passwd', join(homeDir, 'escape-link'))

    const preflight = await src.endpoint().preflight({ botId: bot.id })
    const flagged = preflight.unsafeHomeEntries.map((u) => u.relativePath)
    expect(flagged).toContain('.env')
    expect(flagged).toContain('bootstrap.sh')
    expect(flagged).toContain('escape-link')
    expect(lstatSync(join(homeDir, 'escape-link')).isSymbolicLink()).toBe(true)

    const dst = await createSyntheticHost({
      label: 'unsafe-dst',
      installationId: '20000000-0000-4000-8000-000000000002',
      computerName: 'Dst',
      accountUserId: 'acct-1'
    })
    await expect(
      coordinateBotMoveStage({
        source: src.endpoint(),
        destination: dst.endpoint({ kind: 'paired-device', deviceId: 'dev-1' }),
        botId: bot.id,
        destinationInstallationId: '20000000-0000-4000-8000-000000000002',
        destinationComputerName: 'Dst'
      })
    ).rejects.toThrow()
    expect(src.bots.list()[0].paused).toBe(false)
    expect(src.bots.list()[0].move).toBeUndefined()
  })

  it('rejects Orca account mismatch, same installation, invalid transfer token, and tampered chunk digests', async () => {
    const bot = makeTestBot({
      id: 'bot-auth',
      name: 'Auth Bot',
      folder: 'auth-bot',
      folderWorkspaceId: 'fw-home-auth',
      chatSessionId: null
    })
    const src = await createSyntheticHost({
      label: 'auth-src',
      installationId: '30000000-0000-4000-8000-000000000001',
      computerName: 'Computer A',
      accountUserId: 'acct-alice',
      initialBots: [bot]
    })
    mkdirSync(join(src.botsRoot, bot.folder), { recursive: true })
    writeFileSync(join(src.botsRoot, bot.folder, 'SOUL.md'), '# Auth Bot')

    const wrongAccountDst = await createSyntheticHost({
      label: 'auth-wrong',
      installationId: '30000000-0000-4000-8000-000000000002',
      computerName: 'Computer B',
      accountUserId: 'acct-bob'
    })

    await expect(
      coordinateBotMoveStage({
        source: src.endpoint(),
        destination: wrongAccountDst.endpoint({ kind: 'paired-device', deviceId: 'dev-b' }),
        botId: bot.id,
        destinationInstallationId: '30000000-0000-4000-8000-000000000002',
        destinationComputerName: 'Computer B'
      })
    ).rejects.toThrow(/same Orca account/i)
    expect(src.bots.list()[0].paused).toBe(false)
    expect(src.bots.list()[0].move).toBeUndefined()

    const goodDst = await createSyntheticHost({
      label: 'auth-good',
      installationId: '30000000-0000-4000-8000-000000000003',
      computerName: 'Computer C',
      accountUserId: 'acct-alice'
    })
    const dstEp = goodDst.endpoint({ kind: 'paired-device', deviceId: 'dev-c' })
    const staged = await coordinateBotMoveStage({
      source: src.endpoint(),
      destination: dstEp,
      botId: bot.id,
      destinationInstallationId: '30000000-0000-4000-8000-000000000003',
      destinationComputerName: 'Computer C'
    })
    expect(staged.kind).toBe('staged')
    if (staged.kind !== 'staged') {
      throw new Error('expected staged')
    }

    await expect(
      dstEp.confirm({
        transferToken: 'forged-token',
        moveId: staged.moveId,
        manifestDigest: staged.manifestDigest
      })
    ).rejects.toThrow(/Unauthorized/i)

    const badBytes = Buffer.from('tampered')
    await expect(
      dstEp.stageChunk({
        transferToken: staged.transferToken,
        moveId: staged.moveId,
        chunkId: 'home:0#0',
        sha256: createHash('sha256').update('expected-different').digest('hex'),
        dataBase64: badBytes.toString('base64')
      })
    ).rejects.toThrow(/digest mismatch/i)

    const corruptedSameLen = Buffer.alloc(staged.stageResult.missingChunks.length > 0 ? 1 : 0)
    void corruptedSameLen
    const manifestChunk = src.journal && staged.moveId
    void manifestChunk
    const chunkMeta = await src.endpoint().readChunk({
      botId: bot.id,
      moveId: staged.moveId,
      chunkId: 'home:0#0'
    })
    const flipped = Buffer.from(chunkMeta.dataBase64, 'base64')
    flipped[0] = (flipped[0] ^ 0xff) & 0xff
    await expect(
      dstEp.stageChunk({
        transferToken: staged.transferToken,
        moveId: staged.moveId,
        chunkId: 'home:0#0',
        sha256: chunkMeta.sha256,
        dataBase64: flipped.toString('base64')
      })
    ).rejects.toThrow(/payload checksum failed/i)

    await expect(
      botMemoryEditorSave(join(src.botsRoot, bot.folder, 'SOUL.md'), {
        bots: () => src.bots.list(),
        botsRoot: () => src.botsRoot,
        fs: src.bots.deps.filesystem,
        record: src.bots.memory
      })
    ).rejects.toThrow(/paused for a move/i)

    await coordinateBotMoveAbortOrRestore({
      source: src.endpoint(),
      destination: dstEp,
      moveId: staged.moveId,
      botId: bot.id,
      transferToken: staged.transferToken
    })
    expect(src.bots.list()[0].move).toBeUndefined()

    // Aborted move ID cannot be reused by prepare; finalize rejects unsnapshotted reservations.
    await expect(
      src.endpoint().prepare({
        botId: bot.id,
        moveId: staged.moveId,
        destinationInstallationId: '30000000-0000-4000-8000-000000000003',
        destinationComputerName: 'Computer C'
      })
    ).rejects.toThrow(/aborted/i)

    const prepOnlyId = randomUUID()
    await src.endpoint().prepare({
      botId: bot.id,
      moveId: prepOnlyId,
      destinationInstallationId: '30000000-0000-4000-8000-000000000003',
      destinationComputerName: 'Computer C'
    })
    await expect(
      src.endpoint().finalize({
        botId: bot.id,
        moveId: prepOnlyId,
        manifestDigest: staged.manifestDigest,
        destinationBotId: bot.id,
        destinationInstallationId: '30000000-0000-4000-8000-000000000003',
        destinationComputerName: 'Computer C',
        committedAt: Date.now()
      })
    ).rejects.toThrow(/snapshot/i)
    await src.endpoint().abort({ botId: bot.id, moveId: prepOnlyId, reason: 'cleanup' })

    // Cross-platform attachment path rewriting produces valid JSON with native separators.
    const winToPosix = rewriteAttachmentPathsInJsonText(
      JSON.stringify({
        path: 'C:\\Users\\alice\\.orca\\agent-session-attachments\\11111111-2222-4333-8444-555555555555\\report.png'
      }),
      'C:\\Users\\alice\\.orca\\agent-session-attachments',
      '/home/alice/.orca/agent-session-attachments'
    )
    expect(JSON.parse(winToPosix)).toEqual({
      path: '/home/alice/.orca/agent-session-attachments/11111111-2222-4333-8444-555555555555/report.png'
    })
    const posixToWin = rewriteAttachmentPathsInJsonText(
      JSON.stringify({
        path: '/Users/alice/.orca/agent-session-attachments/11111111-2222-4333-8444-555555555555/report.png'
      }),
      '/Users/alice/.orca/agent-session-attachments',
      'C:\\Users\\alice\\.orca\\agent-session-attachments'
    )
    expect(JSON.parse(posixToWin)).toEqual({
      path: 'C:\\Users\\alice\\.orca\\agent-session-attachments\\11111111-2222-4333-8444-555555555555\\report.png'
    })
  })

  it('blocks on active work unless stopped, and handles colliding IDs via explicit allowIdRemap', async () => {
    const srcBot = makeTestBot({
      id: 'bot-colliding',
      name: 'Collision Bot',
      folder: 'coll-src',
      folderWorkspaceId: 'fw-src',
      chatSessionId: 'chat-shared-id'
    })
    const existingDstBot = makeTestBot({
      id: 'bot-colliding',
      name: 'Existing Bot',
      folder: 'existing-dst',
      folderWorkspaceId: 'fw-dst',
      chatSessionId: 'chat-shared-id'
    })

    const src = await createSyntheticHost({
      label: 'coll-src',
      installationId: '40000000-0000-4000-8000-000000000001',
      computerName: 'Src',
      accountUserId: 'acct-1',
      initialBots: [srcBot],
      automations: [makeTestAutomation('auto-coll-1', srcBot.id)],
      automationRuns: [
        makeTestAutomationRun({
          id: 'run-live-1',
          automationId: 'auto-coll-1',
          status: 'dispatched'
        })
      ]
    })
    mkdirSync(join(src.botsRoot, srcBot.folder), { recursive: true })
    writeFileSync(join(src.botsRoot, srcBot.folder, 'SOUL.md'), '# Collision')
    await seedSourceBotData(src, srcBot)

    // Seed an item created by a different bot to verify CWE-201 maker transcript exclusion.
    await closeTestAgentSessionDatabase(src.rootDir)
    await withTestAgentSessionDatabase(src.rootDir, (db) => {
      const otherRec = makeTestSessionRecord('other-bot-secret-chat', {
        conversationName: 'Other Bot Private Chat',
        location: {
          executionHostId: 'local',
          wslDistro: null,
          workspaceId: 'fw-other-bot',
          workspaceKind: 'folder'
        }
      })
      db.prepare('INSERT INTO agent_session_records (session_id, record_json) VALUES (?, ?)').run(
        otherRec.sessionId,
        JSON.stringify(encodeAgentSessionRecord(otherRec))
      )
      db.prepare(
        'INSERT INTO journal_chat_state (session_id, workspace_id, epoch, last_sequence, highest_fence) VALUES (?, ?, ?, 1, 1)'
      ).run('other-bot-secret-chat', 'fw-other-bot', 'ep-other')
    })
    src.refreshRecordStore(await openTestAgentSessionRecordStore(src.rootDir, { hostId: 'local' }))
    await src.botItemsRemote.add(
      {
        ownerBotId: srcBot.id,
        chatId: srcBot.chatSessionId!,
        source: { kind: 'chat', title: 'Foreign maker item' },
        title: 'Task assigned by another bot',
        status: 'working',
        links: []
      },
      { kind: 'bot', botId: 'other-bot', chatId: 'other-bot-secret-chat' }
    )

    const dst = await createSyntheticHost({
      label: 'coll-dst',
      installationId: '40000000-0000-4000-8000-000000000002',
      computerName: 'Dst',
      accountUserId: 'acct-1',
      initialBots: [existingDstBot],
      automations: [makeTestAutomation('auto-coll-1', existingDstBot.id)]
    })
    const trackedDstItems = trackDispatchLinks((around) =>
      dst.itemsDb.items(join(dst.rootDir, 'bot-items.sqlite'), around)
    )
    Object.assign(dst.runtime, { botItems: { store: () => trackedDstItems.remote } })
    expect((await trackedDstItems.linkedDispatches()).has('disp-old-1')).toBe(false)

    await closeTestAgentSessionDatabase(dst.rootDir)
    await withTestAgentSessionDatabase(dst.rootDir, (db) => {
      const r = makeTestSessionRecord('chat-shared-id', {
        conversationName: 'Destination Original Chat',
        location: {
          executionHostId: 'local',
          wslDistro: null,
          workspaceId: 'fw-dst',
          workspaceKind: 'folder'
        }
      })
      db.prepare('INSERT INTO agent_session_records (session_id, record_json) VALUES (?, ?)').run(
        r.sessionId,
        JSON.stringify(encodeAgentSessionRecord(r))
      )
      db.prepare(
        'INSERT INTO journal_chat_state (session_id, workspace_id, epoch, last_sequence, highest_fence) VALUES (?, ?, ?, 1, 1)'
      ).run('chat-shared-id', 'fw-dst', 'ep-dst')
    })
    dst.refreshRecordStore(await openTestAgentSessionRecordStore(dst.rootDir, { hostId: 'local' }))

    const blocked = await coordinateBotMoveStage({
      source: src.endpoint(),
      destination: dst.endpoint({ kind: 'paired-device', deviceId: 'dev-2' }),
      botId: srcBot.id,
      destinationInstallationId: '40000000-0000-4000-8000-000000000002',
      destinationComputerName: 'Dst'
    })
    expect(blocked.kind).toBe('blocked-active-work')
    if (blocked.kind === 'blocked-active-work') {
      expect(blocked.blockers.some((b) => b.kind === 'active-automation')).toBe(true)
    }

    await expect(
      coordinateBotMoveStage({
        source: src.endpoint(),
        destination: dst.endpoint({ kind: 'paired-device', deviceId: 'dev-2' }),
        botId: srcBot.id,
        stopActiveWork: true,
        destinationInstallationId: '40000000-0000-4000-8000-000000000002',
        destinationComputerName: 'Dst',
        allowIdRemap: false
      })
    ).rejects.toThrow(/already exists/i)

    src.automationRuns[0].status = 'dispatched'
    const staged = await coordinateBotMoveStage({
      source: src.endpoint(),
      destination: dst.endpoint({ kind: 'paired-device', deviceId: 'dev-2' }),
      botId: srcBot.id,
      stopActiveWork: true,
      destinationInstallationId: '40000000-0000-4000-8000-000000000002',
      destinationComputerName: 'Dst',
      destinationName: 'Collision Bot Moved',
      allowIdRemap: true
    })
    expect(staged.kind).toBe('staged')
    if (staged.kind !== 'staged') {
      throw new Error('expected staged')
    }
    expect(src.cancelledRuns.length).toBeGreaterThanOrEqual(1)

    const confirmed = await coordinateBotMoveConfirm({
      source: src.endpoint(),
      destination: dst.endpoint({ kind: 'paired-device', deviceId: 'dev-2' }),
      moveId: staged.moveId,
      botId: srcBot.id,
      manifestDigest: staged.manifestDigest,
      transferToken: staged.transferToken,
      destinationInstallationId: '40000000-0000-4000-8000-000000000002',
      destinationComputerName: 'Dst',
      destinationName: 'Collision Bot Moved',
      allowIdRemap: true
    })

    expect(dst.bots.list().length).toBe(2)
    expect(dst.bots.list().find((b) => b.id === 'bot-colliding')?.name).toBe('Existing Bot')
    const movedBot = dst.bots.list().find((b) => b.id === confirmed.receipt.destinationBotId)!
    expect(movedBot.id).not.toBe('bot-colliding')
    expect(movedBot.name).toBe('Collision Bot Moved')
    expect(movedBot.chatSessionId).not.toBe('chat-shared-id')
    expect(dst.recordStore.getRecord('chat-shared-id')?.conversationName).toBe(
      'Destination Original Chat'
    )
    expect(dst.recordStore.getRecord(movedBot.chatSessionId!)).toBeDefined()
    expect(dst.recordStore.getRecord('other-bot-secret-chat')).toBeNull()
    expect((await trackedDstItems.linkedDispatches()).has('disp-old-1')).toBe(true)

    const dstEpReplay = dst.endpoint({ kind: 'paired-device', deviceId: 'dev-2' })
    const replayedVerify = await dstEpReplay.verify({
      transferToken: staged.transferToken,
      moveId: staged.moveId,
      manifestDigest: staged.manifestDigest
    })
    expect(replayedVerify.state).toBe('completed')
    expect(replayedVerify.destinationBotId).toBe(movedBot.id)

    expect(dst.automations.filter((a) => a.bot?.botId === existingDstBot.id).length).toBe(1)
    expect(dst.automations.filter((a) => a.bot?.botId === movedBot.id).length).toBe(1)
  })
})

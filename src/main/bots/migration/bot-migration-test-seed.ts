import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { encodeAgentSessionRecord } from '../../../shared/agent-session/lifecycle/records/agent-session-record-stored-form'
import type { Bot } from '../../../shared/bot-types'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { runJournalTransaction } from '../../native-chat/agent-session-journal/database/journal-database'
import { writeJournalDomainCurrentItem } from '../../native-chat/agent-session-journal/journal-domain-current-item'
import type { AgentSessionRecordStore } from '../../runtime/agent-session/records/agent-session-record-store'
import { withTestAgentSessionDatabase } from '../../runtime/agent-session/records/agent-session-record-store-persistence.test-fixture'
import {
  closeTestAgentSessionDatabase,
  openTestAgentSessionRecordStore
} from '../../runtime/agent-session/records/agent-session-record-store-test-harness'
import type { BotController } from '../bot-controller'
import type { BotLookAroundStore } from '../bot-look-around-store'
import type { BotsDbWorkerClient } from '../db-worker/bots-db-worker-client'
import { makeTestSessionRecord } from './bot-migration-test-fixtures'

export type SeedableBotHost = {
  rootDir: string
  botsRoot: string
  attachmentRoot: string
  bots: BotController
  lookAround: BotLookAroundStore
  recordStore: AgentSessionRecordStore
  botItemsRemote: ReturnType<BotsDbWorkerClient['items']>
  botWorkRemote: ReturnType<BotsDbWorkerClient['work']>
  refreshRecordStore: (store: AgentSessionRecordStore) => void
}

export async function seedSourceBotData(
  host: SeedableBotHost,
  bot: Bot
): Promise<{ attachmentBytes: Buffer; uploadId: string }> {
  const homeDir = join(host.botsRoot, bot.folder)
  mkdirSync(join(homeDir, 'memory'), { recursive: true })
  mkdirSync(join(homeDir, 'skills', 'release-check'), { recursive: true })
  mkdirSync(join(homeDir, '.orca'), { recursive: true })

  writeFileSync(join(homeDir, 'SOUL.md'), '# Release Bot\n\nHelps coordinate releases.\n')
  writeFileSync(join(homeDir, 'MEMORY.md'), '# Memory\n\n- Production releases happen Tuesdays.\n')
  writeFileSync(join(homeDir, 'memory', 'releases.md'), '# Releases\n\n- v1.0.0 shipped.\n')
  writeFileSync(
    join(homeDir, 'skills', 'release-check', 'SKILL.md'),
    '# Release Check\nVerify changelog.\n'
  )
  writeFileSync(
    join(homeDir, '.orca', 'tools.json'),
    JSON.stringify({
      version: 1,
      servers: [{ id: 'srv-1', name: 'sentry', command: 'npx', args: ['@sentry/mcp'] }]
    })
  )
  const avatarPng = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 1])
  writeFileSync(join(homeDir, 'avatar.png'), avatarPng)

  host.bots.memory.noted(
    bot.id,
    { kind: 'chat', sessionId: bot.chatSessionId!, source: null },
    { added: [{ line: 'Production releases happen Tuesdays.', after: null }], removed: [] }
  )
  host.lookAround.update(bot.id, () => ({
    state: {
      runs: [
        {
          sessionId: 'chat-side-1',
          startedAt: 1000,
          endedAt: 1500,
          source: 'scheduled',
          found: 1
        }
      ],
      suggestions: [],
      dismissals: []
    },
    result: true
  }))
  await host.lookAround.flushed()

  const uploadId = '11111111-2222-4333-8444-555555555555'
  const attachmentBytes = Buffer.from('synthetic-screenshot-payload')
  const attDir = join(host.attachmentRoot, uploadId)
  mkdirSync(attDir, { recursive: true })
  writeFileSync(join(attDir, 'report.png'), attachmentBytes)

  await closeTestAgentSessionDatabase(host.rootDir)

  await withTestAgentSessionDatabase(host.rootDir, (db) => {
    const insRec = db.prepare(
      'INSERT OR REPLACE INTO agent_session_records (session_id, record_json) VALUES (?, ?)'
    )
    const homeRec = makeTestSessionRecord(bot.chatSessionId!, {
      conversationName: 'Release Home Chat',
      location: {
        executionHostId: 'local',
        wslDistro: null,
        workspaceId: folderWorkspaceKey(bot.folderWorkspaceId),
        workspaceKind: 'folder'
      }
    })
    const sideRec = makeTestSessionRecord('chat-side-1', {
      conversationName: 'Repo Work Chat',
      location: {
        executionHostId: 'local',
        wslDistro: null,
        workspaceId: 'repo-src::/Users/src/widget-wt',
        workspaceKind: 'git-worktree'
      }
    })
    insRec.run(homeRec.sessionId, JSON.stringify(encodeAgentSessionRecord(homeRec)))
    insRec.run(sideRec.sessionId, JSON.stringify(encodeAgentSessionRecord(sideRec)))

    db.prepare(
      `INSERT INTO journal_chat_state (session_id, workspace_id, epoch, last_sequence, highest_fence, last_activity_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(homeRec.sessionId, folderWorkspaceKey(bot.folderWorkspaceId), 'epoch-1', 2, 3, 2000)

    db.prepare(
      `INSERT INTO journal_chat_state (session_id, workspace_id, epoch, last_sequence, highest_fence, last_activity_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(sideRec.sessionId, 'repo-src::/Users/src/widget-wt', 'epoch-side', 1, 3, 2000)

    const srcAttachmentPath = join(host.attachmentRoot, uploadId, 'report.png')
    runJournalTransaction(db, () => {
      writeJournalDomainCurrentItem(
        db,
        { sessionId: homeRec.sessionId, epoch: 'epoch-1' },
        {
          item: {
            itemId: 'orca:user:1',
            revision: 1,
            sequence: 1,
            observedAt: 1100,
            body: {
              kind: 'message',
              role: 'user',
              blocks: [{ type: 'text', text: `Check release status (${srcAttachmentPath})` }]
            }
          },
          hidden: false,
          ownerFence: 3,
          writtenSequence: 1
        }
      )
      writeJournalDomainCurrentItem(
        db,
        { sessionId: homeRec.sessionId, epoch: 'epoch-1' },
        {
          item: {
            itemId: 'orca:assistant:2',
            revision: 1,
            sequence: 2,
            observedAt: 1200,
            body: {
              kind: 'message',
              role: 'assistant',
              blocks: [{ type: 'text', text: 'Release checklist is green.' }]
            }
          },
          hidden: false,
          ownerFence: 3,
          writtenSequence: 2
        }
      )
      writeJournalDomainCurrentItem(
        db,
        { sessionId: sideRec.sessionId, epoch: 'epoch-side' },
        {
          item: {
            itemId: 'orca:user:side1',
            revision: 1,
            sequence: 1,
            observedAt: 1300,
            body: {
              kind: 'message',
              role: 'user',
              blocks: [{ type: 'text', text: 'Inspect widget repo' }]
            }
          },
          hidden: false,
          ownerFence: 3,
          writtenSequence: 1
        }
      )
    })
  })

  const freshRecordStore = await openTestAgentSessionRecordStore(host.rootDir, { hostId: 'local' })
  host.refreshRecordStore(freshRecordStore)

  const actor = { kind: 'bot', botId: bot.id, chatId: bot.chatSessionId! } as const
  const { uid } = await host.botItemsRemote.add(
    {
      ownerBotId: bot.id,
      chatId: bot.chatSessionId!,
      source: { kind: 'chat', title: 'Release review' },
      title: 'Prepare v2 release',
      status: 'working',
      links: [{ kind: 'dispatch', ref: 'disp-old-1' }]
    },
    actor
  )
  await host.botItemsRemote.set(uid, { status: 'waiting', note: 'Release window' }, actor)
  await host.botItemsRemote.ownerComment(uid, 'See attached screenshot', { kind: 'owner' }, [
    {
      path: join(host.attachmentRoot, uploadId, 'report.png'),
      name: 'report.png',
      bytes: attachmentBytes.length
    }
  ])

  await host.botWorkRemote.makeCurrent({
    botId: bot.id,
    address: { source: 'chat', externalId: 'chat-side-1' },
    taskId: 'task-work-1',
    dispatchId: 'disp-old-1',
    host: 'local'
  })
  const [liveWork] = await host.botWorkRemote.liveRows(bot.id)
  await host.botWorkRemote.closeBatch([
    { ref: { rowId: liveWork.rowId, generation: liveWork.generation }, reason: 'stopped' }
  ])

  return { attachmentBytes, uploadId }
}

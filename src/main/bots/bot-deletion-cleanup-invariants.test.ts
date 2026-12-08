import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AGENT_SESSION_ATTACHMENTS_DIR_NAME } from '../../shared/agent-session/agent-session-attachments'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { BotItemBotActor, BotItemLinkInput } from './bot-items-input'
import { BotItemsStore } from './bot-items-store'
import { BotSalvageStore, salvageFileIo, salvageStoreFile } from './bot-memory-salvage-store'
import { teammateTabListKey } from './team-share/teammate-rules'

const tempDirs: string[] = []
const disposables: { dispose: () => void }[] = []

afterEach(() => {
  vi.restoreAllMocks()
  for (const item of disposables.splice(0)) {
    item.dispose()
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('bot deletion storage cleanup invariants', () => {
  it('clears bot-items active holds, owed attachment uploads, open items, and PR watches atomically', () => {
    const store = BotItemsStore.open(':memory:')
    disposables.push(store)
    const uploadRoot = `/tmp/orca-uploads/${AGENT_SESSION_ATTACHMENTS_DIR_NAME}`
    const deadUpload = '11111111-1111-4111-8111-111111111111'
    const liveUpload = '22222222-2222-4222-8222-222222222222'
    const seed = (botId: string, pr: string, uploadId: string, links: BotItemLinkInput[]) => {
      const actor: BotItemBotActor = { kind: 'bot', botId, chatId: `chat-${botId}` }
      const { uid } = store.add(
        {
          ownerBotId: botId,
          chatId: actor.chatId,
          source: { kind: 'home', title: null },
          title: botId,
          status: 'working',
          links
        },
        actor
      )
      store.ownerComment(uid, 'Attachment', { kind: 'owner' }, [
        { path: `${uploadRoot}/${uploadId}/a.png`, name: 'a.png', bytes: 10 }
      ])
      store.prWatchArm({
        botId,
        prSubject: pr,
        itemUid: uid,
        chatId: actor.chatId,
        lastEventId: 1,
        now: 100
      })
      return uid
    }

    const deadUid = seed('bot-dead', 'acme/app#42', deadUpload, [
      { kind: 'dispatch', ref: 'disp-dead' },
      { kind: 'pr', ref: 'acme/app#42' },
      { kind: 'automation', ref: 'auto-dead' },
      { kind: 'file', ref: '/work/wt-dead/src/a.ts' }
    ])
    const liveUid = seed('bot-live', 'acme/app#99', liveUpload, [
      { kind: 'dispatch', ref: 'disp-live' },
      { kind: 'pr', ref: 'acme/app#99' },
      { kind: 'automation', ref: 'auto-live' },
      { kind: 'file', ref: '/work/wt-live/src/b.ts' }
    ])
    const query = {
      dispatches: ['disp-dead', 'disp-live'],
      prs: ['acme/app#42', 'acme/app#99'],
      automations: ['auto-dead', 'auto-live'],
      worktreePaths: ['/work/wt-dead', '/work/wt-live']
    }
    expect(store.activeCleanupHolds(query).dispatches).toEqual(
      expect.arrayContaining(['disp-dead', 'disp-live'])
    )
    expect(store.activeCleanupHolds(query).heldWorktreePaths).toEqual(
      expect.arrayContaining(['/work/wt-dead', '/work/wt-live'])
    )
    expect(store.owedCommentAttachmentUploads(uploadRoot)).toEqual(
      expect.arrayContaining([deadUpload, liveUpload])
    )
    expect(store.prWatchByPr('acme/app#42')).toHaveLength(1)

    expect(store.forgetBot('bot-dead', 500)).toEqual({
      closedItems: 1,
      clearedOwedMail: 1,
      deletedPrWatches: true
    })

    const after = store.activeCleanupHolds(query)
    expect(after.dispatches).toEqual(['disp-live'])
    expect(after.prs).toEqual(['acme/app#99'])
    expect(after.automations).toEqual(['auto-live'])
    expect(after.heldWorktreePaths).toEqual(['/work/wt-live'])
    expect(store.owedCommentAttachmentUploads(uploadRoot)).toEqual([liveUpload])
    expect(store.prWatchByPr('acme/app#42')).toEqual([])
    expect(store.prWatchByPr('acme/app#99')).toHaveLength(1)
    expect(store.get(deadUid)?.status).toBe('canceled')
    expect(store.get(liveUid)?.status).toBe('working')
  })

  it('forgets deleted bot entries in bot-memory-salvage.json and prunes orchestration acts-for + settled requests', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-salvage-'))
    tempDirs.push(dir)
    const file = salvageStoreFile(dir)
    const salvage = new BotSalvageStore(salvageFileIo(() => file))
    await salvage.recordMoved('bot-dead', '2026-12', ['- 2026-12-01 old fact'], 100)
    await salvage.recordMoved('bot-live', '2026-12', ['- 2026-12-02 live fact'], 100)

    await salvage.forget('bot-dead')
    expect(Object.keys((await salvage.get('bot-dead')).sources)).toHaveLength(0)
    expect(Object.keys((await salvage.get('bot-live')).sources)).toHaveLength(1)
    const reloaded = new BotSalvageStore(salvageFileIo(() => file))
    expect(Object.keys((await reloaded.get('bot-dead')).sources)).toHaveLength(0)
    expect(Object.keys((await reloaded.get('bot-live')).sources)).toHaveLength(1)

    const db = new OrchestrationDb(':memory:')
    disposables.push({ dispose: () => db.close() })
    db.recordBotConversationActsFor('sess-dead', { actsFor: [{ kind: 'owner' }] })
    db.recordBotConversationActsFor('sess-dead-mate', {
      actsFor: [{ kind: 'owner' }],
      listHolder: teammateTabListKey({ botId: 'bot-dead', accountId: 'acct-1' })
    })
    db.recordBotConversationActsFor('sess-live', { actsFor: [{ kind: 'owner' }] })

    const admit = (id: string, toBotId: string, purpose: 'handoff' | 'question') =>
      db.admitBotRequest({
        rootKey: id,
        fromBotId: 'bot-live',
        toBotId,
        purpose,
        depth: 1,
        record: '{}',
        message: { id, from: 'a', to: 'b', subject: id, body: id }
      })
    admit('msg-settled', 'bot-dead', 'handoff')
    db.recordBotRequestOutcome('msg-settled', 'dropped')
    admit('msg-open', 'bot-dead', 'question')
    admit('msg-live', 'bot-other', 'handoff')
    db.recordBotRequestOutcome('msg-live', 'answered')

    expect(
      db.deleteBotConversationActsFor({
        sessionIds: ['sess-dead'],
        listHolderPrefix: teammateTabListKey({ botId: 'bot-dead', accountId: '' })
      })
    ).toBe(2)
    expect(db.getBotConversationActsFor('sess-dead')).toBeUndefined()
    expect(db.getBotConversationActsFor('sess-dead-mate')).toBeUndefined()
    expect(db.getBotConversationActsFor('sess-live')).toBeDefined()

    expect(db.pruneSettledBotRequests('bot-dead')).toBe(1)
    expect(db.getBotRequest('msg-settled')).toBeUndefined()
    expect(db.getBotRequestOutcome('msg-settled')).toBeNull()
    expect(db.getBotRequest('msg-open')).toBeDefined()
    expect(db.getBotRequest('msg-live')).toBeDefined()
  })
})

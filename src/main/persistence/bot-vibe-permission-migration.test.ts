import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { makeTestBot } from '../../shared/bots/core/bot.test-fixture'
import { botStartingPermission } from '../../shared/bots/access/bot-access-reach'
import { BotSchema } from '../../shared/bot-types'
import {
  closeTestStores,
  createStore,
  readPersistedState,
  testState,
  writeDataFile
} from './persistence-test-harness'

it.each([true, false])(
  'keeps old Vibe bot Auto asking across migration=%s, saves explicit Smart and survives reopen',
  async (migrated) => {
    testState.dir = mkdtempSync(join(tmpdir(), 'vibe-bot-permission-'))
    const vibe = makeTestBot({ agent: 'mistral-vibe', permissionMode: 'auto' })
    const claude = makeTestBot({ id: 'claude', agent: 'claude', permissionMode: 'auto' })
    const draft = makeTestBot({ ...vibe, id: 'draft' })
    const quarantined = { ...vibe, id: 'recovered-vibe', folder: '旧 名字' }
    try {
      expect(BotSchema.parse(vibe).permissionMode).toBe('auto')
      writeDataFile({
        schemaVersion: 1,
        repos: [],
        worktreeMeta: {},
        settings: { agentPermissionDefault: 'auto' },
        ui: {},
        githubCache: { pr: {}, issue: {} },
        workspaceSession: {},
        botsPermissionDefaultMigrated: migrated,
        bots: [vibe, claude, quarantined],
        botOfferDrafts: { draft }
      })
      let store = createStore()
      expect(store.getBots().find((bot) => bot.id === vibe.id)?.permissionMode).toBe('ask')
      expect(
        botStartingPermission(
          store.getBots().find((bot) => bot.id === vibe.id)!,
          'auto'
        ).mode
      ).toBe('ask')
      expect(store.getBots().find((bot) => bot.id === claude.id)?.permissionMode).toBe('auto')
      expect(
        store.getBotsIncludingPending().find((bot) => bot.id === draft.id)?.permissionMode
      ).toBe('ask')
      await store.flushAsync()
      await closeTestStores()
      const saved = readPersistedState()
      expect(saved.botsUnreadable).toEqual([quarantined])
      writeDataFile({ ...saved, botsUnreadable: [{ ...quarantined, folder: vibe.folder }] })
      store = createStore()
      expect(store.getBots().find((bot) => bot.id === vibe.id)?.permissionMode).toBe('ask')
      expect(store.getBots().find((bot) => bot.id === quarantined.id)?.permissionMode).toBe('ask')
      store.saveBot(
        { ...store.getBots().find((bot) => bot.id === vibe.id)!, permissionMode: 'auto' },
        { ...vibe, id: 'second-vibe' },
        { ...claude, name: 'Renamed Claude' }
      )
      expect(store.getBots().map((bot) => bot.id)).toEqual([
        vibe.id,
        claude.id,
        quarantined.id,
        'second-vibe'
      ])
      store.saveBotOfferDraft({ ...draft, permissionMode: 'auto' })
      await store.flushAsync()
      await closeTestStores()
      expect(
        readPersistedState().botsNewerAgents?.find((bot) => bot.id === vibe.id)?.vibeSmartApproval
      ).toBe(true)
      store = createStore()
      const smart = store.getBots().find((bot) => bot.id === vibe.id)!
      expect(botStartingPermission(smart, 'ask').mode).toBe('auto')
      expect(store.getBots().find((bot) => bot.id === 'second-vibe')).toMatchObject({
        permissionMode: 'auto',
        vibeSmartApproval: true
      })
      expect(store.getBots().find((bot) => bot.id === claude.id)).toMatchObject({
        name: 'Renamed Claude',
        permissionMode: 'auto'
      })
      expect(
        store.getBotsIncludingPending().find((bot) => bot.id === draft.id)?.permissionMode
      ).toBe('auto')
      store.saveBot({ ...smart, name: 'Renamed' })
      await store.flushAsync()
      await closeTestStores()
      const downgraded = readPersistedState()
      for (const bot of downgraded.botsNewerAgents ?? []) {
        delete bot.vibeSmartApproval
      }
      writeDataFile(downgraded)
      store = createStore()
      expect(store.getBots().find((bot) => bot.id === vibe.id)?.permissionMode).toBe('ask')
      expect(store.getBots().find((bot) => bot.id === claude.id)?.permissionMode).toBe('auto')
    } finally {
      await closeTestStores()
      rmSync(testState.dir, { recursive: true, force: true })
    }
  }
)

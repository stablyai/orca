import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BotSchema, type Bot } from '../../shared/bot-types'
import { migratePlaintextCredentials } from '../orcad/credentials/orcad-plaintext-credential-migration'
import { FakeTelegramServer } from './__tests__/fake-telegram-server'
import { TelegramCredentialStore } from './telegram-credential-store'
import {
  isTelegramUserAllowed,
  mergeTelegramAllowlistMembers,
  TelegramMidTurnReplies
} from './telegram-direct-send'
import { TelegramHostService } from './telegram-host-service'
import { TelegramStateStore } from './telegram-state-store'

const TOKEN = ['777010', `TEST_ONLY_direct_${'a'.repeat(20)}`].join(':')

describe('telegram direct send, mid-turn reply & plaintext migration', () => {
  let dir = ''
  let fake: FakeTelegramServer
  let host: TelegramHostService
  let bot: Bot

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'orca-tg-direct-'))
    fake = new FakeTelegramServer()
    fake.registerBot(TOKEN, {
      id: 777010,
      is_bot: true,
      first_name: 'Scout',
      username: 'scout_direct_bot'
    })
    await fake.start()
    bot = BotSchema.parse({
      id: 'bot-1',
      name: 'Scout',
      hostId: 'local',
      folder: 'scout',
      folderWorkspaceId: 'ws-1',
      agent: 'claude',
      avatar: null,
      paused: false,
      notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
      members: [],
      slack: null,
      linear: null,
      github: null,
      createdAt: 1,
      updatedAt: 1
    })
    host = new TelegramHostService({
      userDataPath: dir,
      getBots: () => [bot],
      seam: () => null,
      host: () => ({}),
      credentialStore: new TelegramCredentialStore(join(dir, 'bots.enc')),
      stateStore: new TelegramStateStore(join(dir, 'state.json')),
      isEnabled: () => true,
      apiBaseUrl: fake.baseUrl
    })
    await host.start()
  })

  afterEach(async () => {
    host.stop()
    await fake.close()
    await rm(dir, { recursive: true, force: true })
  })

  it('enforces fail-closed allowlist rules per Telegram bot', () => {
    const cred = { telegramBotId: '777010', ownerUserId: '5001' }
    const members = [
      { id: '6002', name: 'Alex', source: 'telegram', workspaceId: '777010' },
      { id: '7003', name: 'OtherBot', source: 'telegram', workspaceId: '888888' },
      { id: '8004', name: 'SlackOnly', source: 'slack', workspaceId: '777010' }
    ]
    expect(isTelegramUserAllowed({ telegramBotId: '777010' }, { members: [] }, '5001')).toBe(false)
    expect(isTelegramUserAllowed(cred, { members }, '5001')).toBe(true)
    expect(isTelegramUserAllowed(cred, { members }, '6002')).toBe(true)
    expect(isTelegramUserAllowed(cred, { members }, '7003')).toBe(false)
    expect(isTelegramUserAllowed(cred, { members }, '8004')).toBe(false)
    expect(isTelegramUserAllowed(cred, { members }, '9999')).toBe(false)

    const merged = mergeTelegramAllowlistMembers(members, '777010', '5001', [
      { userId: '5001' },
      { userId: '6002' },
      { userId: '6009', name: 'Sam' }
    ])
    expect(merged?.map((m) => m.id)).toEqual(['6002', '7003', '8004', '6009'])
  })

  it('delivers and deduplicates mid-turn replies directly to Telegram without ConnectorCloud', async () => {
    await host.attachBot({
      telegramBotId: '777010',
      botToken: TOKEN,
      botUsername: 'scout_direct_bot',
      botName: 'Scout',
      botId: bot.id,
      ownerUserId: '5001',
      updatedAt: '2026-01-01T00:00:00.000Z'
    })
    const replies = new TelegramMidTurnReplies()
    const externalId = 'telegram:777010:5001:dm'

    const [first, duplicate] = await Promise.all([
      replies.deliver(host, externalId, 'reply-1', 'Progress update **1**'),
      replies.deliver(host, externalId, 'reply-1', 'Progress update **1**')
    ])
    expect(first?.status).toBe('posted')
    expect(duplicate).toEqual(first)
    expect(await replies.deliver(host, externalId, 'reply-1', 'Progress update **1**')).toEqual(
      first
    )
    const sent = fake.recordedCalls.filter((c) => c.token === TOKEN && c.method === 'sendMessage')
    expect(sent).toHaveLength(1)
    expect(String(sent[0]?.body.text ?? '')).toContain('<b>1</b>')
  })

  it('seals plaintext bots.enc during orcad plaintext credential migration', async () => {
    const filePath = join(dir, 'plain-bots.enc')
    const plaintext = JSON.stringify({ version: 1, bots: {} })
    await writeFile(filePath, plaintext, 'utf8')
    const fakeStore = {
      isEncryptionAvailable: () => true,
      describeProtectionGap: () => null,
      encryptString: (value: string) => Buffer.from(`SEALED:${value}`, 'utf8'),
      decryptString: (buf: Buffer) => buf.toString('utf8').replace(/^SEALED:/, '')
    }
    const result = await migratePlaintextCredentials(fakeStore, [{ path: filePath, raw: true }])
    expect(result).toEqual({ sealed: 1, failed: 0 })
    const sealed = await readFile(filePath, 'utf8')
    expect(sealed).toBe(`SEALED:${plaintext}`)
  })
})

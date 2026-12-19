import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { TelegramPostedMessages } from './telegram-posted-messages'
import { TelegramStateStore } from './telegram-state-store'

const SCOUT = { telegramBotId: '777001', botId: 'bot-scout', ownerUserId: '5001' }

let dir: string
let file: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'telegram-posted-'))
  file = join(dir, 'posted-messages.json')
})

afterEach(() => rm(dir, { recursive: true, force: true }))

it("never hands one link's posts to another Orca bot or owner, even when its purge was lost", async () => {
  await new TelegramPostedMessages(file).record(SCOUT, 5001, 10)
  const restarted = new TelegramPostedMessages(file)
  expect(await restarted.has(SCOUT, 5001, 10)).toBe(true)
  for (const other of [
    { ...SCOUT, botId: 'bot-relay' },
    { ...SCOUT, ownerUserId: '6001' },
    { ...SCOUT, telegramBotId: '888002' }
  ]) {
    expect(await restarted.has(other, 5001, 10)).toBe(false)
  }
  const relay = { ...SCOUT, botId: 'bot-relay' }
  await restarted.record(relay, 5001, 11)
  expect(await restarted.has(relay, 5001, 10)).toBe(false)
  expect(await restarted.has(SCOUT, 5001, 10)).toBe(false)
})

it('outlives an older Orca that rewrites state.json, and goes with a disconnect', async () => {
  const statePath = join(dir, 'state.json')
  const store = new TelegramStateStore(statePath)
  await store.setOffset(SCOUT.telegramBotId, 7)
  await store.posted.record(SCOUT, 5001, 10)
  await store.flush()
  expect(await readFile(statePath, 'utf8')).not.toContain('5001:10')

  await writeFile(statePath, JSON.stringify({ version: 1, bots: {} }))
  const upgraded = new TelegramStateStore(statePath)
  expect(await upgraded.posted.has(SCOUT, 5001, 10)).toBe(true)
  await upgraded.purgeBot(SCOUT.telegramBotId)
  expect(await new TelegramPostedMessages(file).has(SCOUT, 5001, 10)).toBe(false)
})

it('purges again after a purge it could not save', async () => {
  const posted = new TelegramPostedMessages(file)
  await posted.record(SCOUT, 5001, 10)
  const saved = await readFile(file, 'utf8')
  await rm(file)
  await mkdir(join(file, 'blocked'), { recursive: true })
  await expect(posted.purge(SCOUT.telegramBotId)).rejects.toThrow()
  expect(await posted.has(SCOUT, 5001, 10)).toBe(false)

  await rm(file, { recursive: true })
  await writeFile(file, saved)
  await posted.purge(SCOUT.telegramBotId)
  expect(await new TelegramPostedMessages(file).has(SCOUT, 5001, 10)).toBe(false)
})

it.each(['{ not json', '{"version":2,"bots":{"888002":{"posts":[]}}}'])(
  'sets a file it cannot read aside instead of overwriting it: %s',
  async (unreadable) => {
    await writeFile(file, unreadable)
    const posted = new TelegramPostedMessages(file)
    await posted.record(SCOUT, 5001, 10)
    expect(await posted.has(SCOUT, 5001, 10)).toBe(true)
    const kept = (await readdir(dir)).filter((name) => name.endsWith('.bak'))
    expect(kept).toHaveLength(1)
    expect(await readFile(join(dir, kept[0]!), 'utf8')).toBe(unreadable)
  }
)

it('keeps the newest 2,000, and still knows a post it could not save', async () => {
  const messages = Array.from({ length: 2_000 }, (_, i) => `5001:${i + 1}`)
  const { telegramBotId, ...owner } = SCOUT
  await writeFile(
    file,
    JSON.stringify({ version: 1, bots: { [telegramBotId]: { ...owner, messages } } })
  )
  const posted = new TelegramPostedMessages(file)
  await posted.record(SCOUT, 5001, 2_001)
  expect(await posted.has(SCOUT, 5001, 1)).toBe(false)
  expect(await posted.has(SCOUT, 5001, 2)).toBe(true)

  await rm(file)
  await mkdir(join(file, 'blocked'), { recursive: true })
  await expect(posted.record(SCOUT, 5001, 2_002)).rejects.toThrow()
  expect(await posted.has(SCOUT, 5001, 2_002)).toBe(true)
})

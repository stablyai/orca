import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { BotLookAroundStore } from './bot-look-around-store'
import { applyClosedChatGuidance } from './bot-close-review-guidance'

let folder: string | undefined

afterEach(async () => {
  if (folder) {
    await rm(folder, { recursive: true, force: true })
  }
  folder = undefined
})

it('reserves each eligible input once, permits new input after settlement, and caps history', async () => {
  let saved: string | null = null
  const store = new BotLookAroundStore(
    {
      read: () => saved,
      write: async (text) => {
        saved = text
      }
    },
    () => {}
  )
  expect(store.beginCloseReview('bot-a', 'closed-chat', 'input-v1', 'review-a', 1)).toBe(true)
  expect(store.beginCloseReview('bot-a', 'closed-chat', 'input-v1', 'replay-a', 2)).toBe(false)
  expect(store.beginCloseReview('bot-a', 'closed-chat', 'input-v2', 'racing-b', 3)).toBe(false)
  store.settleCloseReview('bot-a', 'closed-chat', 'input-v1')
  expect(store.beginCloseReview('bot-a', 'closed-chat', 'input-v2', 'review-b', 4)).toBe(true)
  expect(store.beginCloseReview('bot-a', 'closed-chat', 'input-v2', 'replay-b', 5)).toBe(false)
  await store.flushed()
  expect(store.botOfCloseReview('review-a')).toBeNull()
  expect(store.botOfCloseReview('review-b')).toBe('bot-a')
  expect(JSON.parse(saved ?? '{}').bots['bot-a'].closeReviews).toEqual([
    {
      sourceSessionId: 'closed-chat',
      sessionId: 'review-b',
      startedAt: 4,
      inputVersion: 'input-v2',
      settled: false
    }
  ])

  for (let index = 0; index < 130; index++) {
    const sourceSessionId = `chat-${index}`
    const inputVersion = `version-${index}`
    expect(
      store.beginCloseReview('bot-a', sourceSessionId, inputVersion, `review-${index}`, index)
    ).toBe(true)
    store.settleCloseReview('bot-a', sourceSessionId, inputVersion)
  }
  await store.flushed()
  expect(store.get('bot-a').closeReviews).toHaveLength(128)
  expect(JSON.parse(saved ?? '{}').bots['bot-a'].closeReviews).toHaveLength(128)
})

it('appends bounded guidance once while preserving manual SOUL.md content and no-op writes', async () => {
  folder = await mkdtemp(join(tmpdir(), 'orca-close-review-'))
  const path = join(folder, 'SOUL.md')
  await writeFile(path, '# Bot\n\nManual guidance.\n')
  expect(await applyClosedChatGuidance(path, ['Prefers concise answers.'])).toBe(true)
  const first = await readFile(path, 'utf8')
  expect(first).toContain('Manual guidance.')
  expect(first).toContain('- Prefers concise answers.')
  expect(await applyClosedChatGuidance(path, ['Prefers concise answers.'])).toBe(false)
  expect(await readFile(path, 'utf8')).toBe(first)
  await writeFile(path, `${first}\nManual trailing note.\n`)
  expect(await applyClosedChatGuidance(path, ['Keep headings intact.'])).toBe(true)
  expect(await readFile(path, 'utf8')).toContain('Manual trailing note.')
})

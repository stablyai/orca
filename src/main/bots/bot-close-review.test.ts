import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { BotLookAroundStore } from './bot-look-around-store'
import { applyClosedChatGuidance } from './bot-close-review'

let folder: string | undefined

afterEach(async () => {
  if (folder) {
    await rm(folder, { recursive: true, force: true })
  }
  folder = undefined
})

it('reserves each closed source session once and persists the tool-free review identity', async () => {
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
  expect(store.beginCloseReview('bot-a', 'closed-chat', 'review-a', 1)).toBe(true)
  await store.flushed()
  expect(store.beginCloseReview('bot-a', 'closed-chat', 'review-b', 2)).toBe(false)
  expect(store.botOfCloseReview('review-a')).toBe('bot-a')
  expect(JSON.parse(saved ?? '{}').bots['bot-a'].closeReviews).toEqual([
    { sourceSessionId: 'closed-chat', sessionId: 'review-a', startedAt: 1 }
  ])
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

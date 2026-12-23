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

it('recovers failed reservations, reserves each input once, preserves session ownership, and caps history', async () => {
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
  store.finishCloseReview('bot-a', 'review-a', 'failed')
  expect(store.beginCloseReview('bot-a', 'closed-chat', 'input-v1', 'review-a-retry', 4)).toBe(true)
  store.finishCloseReview('bot-a', 'review-a-retry', 'completed')
  expect(store.beginCloseReview('bot-a', 'closed-chat', 'input-v2', 'review-b', 5)).toBe(true)
  expect(store.beginCloseReview('bot-a', 'closed-chat', 'input-v2', 'replay-b', 6)).toBe(false)
  store.finishCloseReview('bot-a', 'review-b', 'completed')
  expect(store.botOfCloseReview('review-a')).toBe('bot-a')
  expect(store.botOfCloseReview('review-a-retry')).toBe('bot-a')
  expect(store.botOfCloseReview('review-b')).toBe('bot-a')
  await store.flushed()
  expect(JSON.parse(saved ?? '{}').bots['bot-a'].closeReviews).toEqual([
    {
      sourceSessionId: 'closed-chat',
      sessionId: 'review-a',
      startedAt: 1,
      inputVersion: 'input-v1',
      status: 'failed',
      settled: false
    },
    {
      sourceSessionId: 'closed-chat',
      sessionId: 'review-a-retry',
      startedAt: 4,
      inputVersion: 'input-v1',
      status: 'completed',
      settled: true
    },
    {
      sourceSessionId: 'closed-chat',
      sessionId: 'review-b',
      startedAt: 5,
      inputVersion: 'input-v2',
      status: 'completed',
      settled: true
    }
  ])

  for (let index = 0; index < 130; index++) {
    const sourceSessionId = `chat-${index}`
    const inputVersion = `version-${index}`
    expect(
      store.beginCloseReview('bot-a', sourceSessionId, inputVersion, `review-${index}`, index)
    ).toBe(true)
    store.finishCloseReview('bot-a', `review-${index}`, 'completed')
  }
  await store.flushed()
  expect(store.get('bot-a').closeReviews).toHaveLength(128)
  expect(JSON.parse(saved ?? '{}').bots['bot-a'].closeReviews).toHaveLength(128)
})

it('keeps an interrupted reservation across store reload until runtime recovery marks it failed', async () => {
  let saved = JSON.stringify({
    bots: {
      'bot-a': {
        runs: [],
        suggestions: [],
        closeReviews: [
          {
            sourceSessionId: 'closed-chat',
            sessionId: 'orphaned-review',
            startedAt: 10,
            inputVersion: 'input-v1',
            status: 'pending'
          }
        ]
      }
    }
  })
  const store = new BotLookAroundStore(
    {
      read: () => saved,
      write: async (text) => {
        saved = text
      }
    },
    () => {}
  )
  expect(store.beginCloseReview('bot-a', 'closed-chat', 'input-v1', 'duplicate', 11)).toBe(false)
  store.finishCloseReview('bot-a', 'orphaned-review', 'failed')
  expect(store.beginCloseReview('bot-a', 'closed-chat', 'input-v1', 'retry', 12)).toBe(true)
})

it('retries a reservation after a transient persistence failure', async () => {
  let saved: string | null = null
  let failWrite = true
  const store = new BotLookAroundStore(
    {
      read: () => saved,
      write: async (text) => {
        if (failWrite) {
          failWrite = false
          throw new Error('synthetic persistence failure')
        }
        saved = text
      }
    },
    () => {}
  )
  expect(store.beginCloseReview('bot-a', 'closed-chat', 'input-v1', 'review-failed-write', 1)).toBe(
    true
  )
  await expect(store.flushed()).rejects.toThrow('synthetic persistence failure')
  store.finishCloseReview('bot-a', 'review-failed-write', 'failed')
  await store.flushed()
  expect(store.beginCloseReview('bot-a', 'closed-chat', 'input-v1', 'review-retry', 2)).toBe(true)
  await store.flushed()
  expect(store.get('bot-a').closeReviews?.at(-1)).toMatchObject({
    sessionId: 'review-retry',
    status: 'pending'
  })
  expect(JSON.parse(saved ?? '{}').bots['bot-a'].closeReviews).toHaveLength(2)
})

it('replaces only exact managed guidance and appends bounded rules without overwriting manual content', async () => {
  folder = await mkdtemp(join(tmpdir(), 'orca-close-review-'))
  const path = join(folder, 'SOUL.md')
  await writeFile(path, '# Bot\n\nManual guidance.\n')
  expect(
    await applyClosedChatGuidance(path, {
      guidance: ['Prefers concise answers.'],
      replacements: []
    })
  ).toBe(true)
  const first = await readFile(path, 'utf8')
  expect(first).toContain('Manual guidance.')
  expect(first).toContain('- Prefers concise answers.')
  expect(
    await applyClosedChatGuidance(path, {
      guidance: ['Prefers concise answers.'],
      replacements: []
    })
  ).toBe(false)
  expect(await readFile(path, 'utf8')).toBe(first)
  await writeFile(path, `${first}\nManual trailing note.\n`)
  expect(
    await applyClosedChatGuidance(path, { guidance: ['Keep headings intact.'], replacements: [] })
  ).toBe(true)
  expect(await readFile(path, 'utf8')).toContain('Manual trailing note.')
  expect(
    await applyClosedChatGuidance(path, {
      guidance: [],
      replacements: [{ from: 'Prefers concise answers.', to: 'Prefers detailed answers.' }]
    })
  ).toBe(true)
  const corrected = await readFile(path, 'utf8')
  expect(corrected).toContain('- Prefers detailed answers.')
  expect(corrected).not.toContain('- Prefers concise answers.')
  expect(corrected).toContain('Manual trailing note.')
  expect(
    await applyClosedChatGuidance(path, {
      guidance: [],
      replacements: [{ from: 'Prefers concise answers.', to: 'Prefers very detailed answers.' }]
    })
  ).toBe(false)
  expect(await readFile(path, 'utf8')).toBe(corrected)
})

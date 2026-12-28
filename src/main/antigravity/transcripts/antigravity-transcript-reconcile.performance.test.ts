// Perf contract: an unchanged Antigravity transcript costs one stat per refresh, with no directory
// walk, payload read or journal write (#703, #39805); closing a chat mid-flight ends the flight at
// once instead of at the reconcile deadline (#37263).
import type * as FsPromises from 'node:fs/promises'
import { mkdir, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { antigravitySessionSlotDir } from '../sessions/antigravity-session-store'
import {
  cleanupAntigravityReconcileHarnesses,
  seedCompletedNativeTurn,
  setupAntigravityReconcileHarness,
  TEST_NOW,
  TEST_PROVIDER_SESSION_ID
} from './antigravity-transcript-reconcile.test-fixture'
import {
  forgetReconcileCacheEntry,
  getReconcileCacheEntry
} from './antigravity-transcript-reconcile-cache'

const fsCalls = vi.hoisted(() => ({ stat: 0, readdir: 0, open: 0, readFile: 0 }))
const fsHang = vi.hoisted(() => ({ stat: false }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  const counted =
    <K extends keyof typeof fsCalls>(name: K, fn: (...args: never[]) => unknown) =>
    (...args: never[]) => {
      fsCalls[name]++
      return fn(...args)
    }
  return {
    ...actual,
    stat: counted('stat', (...args: Parameters<typeof actual.stat>) =>
      fsHang.stat ? new Promise(() => {}) : actual.stat(...args)
    ),
    readdir: counted('readdir', actual.readdir),
    open: counted('open', actual.open),
    readFile: counted('readFile', actual.readFile)
  }
})

const at = (seconds: number) => new Date(TEST_NOW + seconds * 1000).toISOString()
const line = (step: number, source: string, type: string, content: string, seconds: number) =>
  JSON.stringify({
    step_index: step,
    source,
    type,
    status: 'DONE',
    created_at: at(seconds),
    content
  })

function resetCounts() {
  fsCalls.stat = fsCalls.readdir = fsCalls.open = fsCalls.readFile = 0
}

beforeEach(() => {
  resetCounts()
  fsHang.stat = false
})
afterEach(async () => {
  vi.useRealTimers()
  await cleanupAntigravityReconcileHarnesses()
})

async function chatWithExternalTurn(sessionId: string) {
  const harness = await setupAntigravityReconcileHarness(sessionId)
  const live = await harness.openForWrite()
  await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-1',
    prompt: 'Inspect the layout',
    reply: 'Layout looks clean.',
    turnIndex: 1
  })
  await live.close()
  // The chat's own session slot holds the top-priority full transcript.
  const logs = join(
    antigravitySessionSlotDir(getProfileUserDataPath(), sessionId),
    'brain',
    TEST_PROVIDER_SESSION_ID,
    '.system_generated',
    'logs'
  )
  await mkdir(logs, { recursive: true })
  const transcript = join(logs, 'transcript_full.jsonl')
  await writeFile(
    transcript,
    `${[
      line(0, 'USER_EXPLICIT', 'USER_INPUT', '<USER_REQUEST>Inspect the layout</USER_REQUEST>', 1),
      line(1, 'MODEL', 'PLANNER_RESPONSE', 'Layout looks clean.', 2),
      line(2, 'USER_EXPLICIT', 'USER_INPUT', '<USER_REQUEST>Continue outside</USER_REQUEST>', 10),
      line(3, 'MODEL', 'PLANNER_RESPONSE', 'Continued in the terminal.', 11)
    ].join('\n')}\n`
  )
  const stamp = new Date(TEST_NOW + 20_000)
  await utimes(transcript, stamp, stamp)

  return harness
}

it('reconciles an external turn once, then revalidates the unchanged transcript with one stat', async () => {
  const sessionId = 'perf-warm-mono'
  const harness = await chatWithExternalTurn(sessionId)
  const opened = await harness.openAtRest()
  const texts = (await harness.readItems(opened.journal)).flatMap((item) =>
    item.body.kind === 'message' && item.body.blocks[0]?.type === 'text'
      ? [item.body.blocks[0].text]
      : []
  )
  expect(texts).toContain('Continued in the terminal.')

  const cursor = opened.journal.cursor()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  resetCounts()
  await harness.refreshAtRest(opened)
  expect(fsCalls).toEqual({ stat: 1, readdir: 0, open: 0, readFile: 0 })
  expect(opened.journal.cursor()).toEqual(cursor)

  forgetReconcileCacheEntry(sessionId)
  resetCounts()
  await harness.refreshAtRest(opened)
  expect(fsCalls.open).toBeGreaterThan(0)
  expect(opened.journal.cursor()).toEqual(cursor)
  vi.useRealTimers()
})

// Perf contract: repeat focus must skip filesystem probes for a missing transcript during cooldown (#69397).
it('caches missing transcript ENOENT under the 30 s cooldown with zero FS calls on repeat focus', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  try {
    const sessionId = 'perf-missing-cooldown'
    const harness = await setupAntigravityReconcileHarness(sessionId)
    const live = await harness.openForWrite()
    await seedCompletedNativeTurn(live, {
      sessionId,
      clientMessageId: 'msg-missing-1',
      prompt: 'No transcript on disk',
      reply: 'Still works.',
      turnIndex: 1
    })
    await live.close()

    const opened = await harness.openAtRest()
    expect(getReconcileCacheEntry(sessionId)).toMatchObject({
      outcome: 'cooldown',
      cacheKey: 'missing'
    })

    resetCounts()
    await harness.refreshAtRest(opened)
    await harness.refreshAtRest(opened)
    expect(fsCalls).toEqual({ stat: 0, readdir: 0, open: 0, readFile: 0 })
  } finally {
    vi.useRealTimers()
  }
})

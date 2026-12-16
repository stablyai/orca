// Perf contract: an unchanged Antigravity transcript costs one stat per refresh, with no directory
// walk, payload read or journal write (#703, #39805); closing a chat mid-flight ends the flight at
// once instead of at the reconcile deadline (#37263).
import type * as FsPromises from 'node:fs/promises'
import { mkdir, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import { antigravitySessionSlotDir } from './antigravity-session-store'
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

it('a chat closed while its transcript stat hangs ends the flight and writes nothing', async () => {
  const sessionId = 'perf-closed-mid-flight'
  const harness = await chatWithExternalTurn(sessionId)
  const opened = await harness.openAtRest()
  const cursor = opened.journal.cursor()
  const stamp = getReconcileCacheEntry(sessionId)
  expect(stamp).toBeDefined()

  fsHang.stat = true
  resetCounts()
  // The 10 s reconcile deadline never fires, so only the close can end the flight.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const closed = new AbortController()
  const refresh = harness.refreshAtRest(opened, undefined, closed.signal)
  await vi.waitFor(() => expect(fsCalls.stat).toBe(1))
  closed.abort(new Error('session-closed-or-replaced'))
  await refresh
  vi.useRealTimers()

  expect(getReconcileCacheEntry(sessionId)).toEqual(stamp)
  expect(fsCalls).toEqual({ stat: 1, readdir: 0, open: 0, readFile: 0 })
  expect(opened.journal.cursor()).toEqual(cursor)
})

it('does not stamp duplicate continued-outside dividers across consecutive external turns, but adds one after a new Orca turn', async () => {
  const sessionId = 'perf-no-dup-divider'
  const harness = await chatWithExternalTurn(sessionId)
  const opened = await harness.openAtRest()
  const countDividers = async () =>
    (await harness.readItems(opened.journal)).filter(
      (item) =>
        item.body.kind === 'status' &&
        (item.body.presentation === 'continued-outside' ||
          item.body.presentation === 'continued-outside-rewound')
    ).length

  expect(await countDividers()).toBe(1)

  // Second consecutive external turn with a focus/reconcile between them keeps a single divider.
  const transcript = join(
    antigravitySessionSlotDir(getProfileUserDataPath(), sessionId),
    'brain',
    TEST_PROVIDER_SESSION_ID,
    '.system_generated',
    'logs',
    'transcript_full.jsonl'
  )
  await writeFile(
    transcript,
    `${[
      line(0, 'USER_EXPLICIT', 'USER_INPUT', '<USER_REQUEST>Inspect the layout</USER_REQUEST>', 1),
      line(1, 'MODEL', 'PLANNER_RESPONSE', 'Layout looks clean.', 2),
      line(2, 'USER_EXPLICIT', 'USER_INPUT', '<USER_REQUEST>Continue outside</USER_REQUEST>', 10),
      line(3, 'MODEL', 'PLANNER_RESPONSE', 'Continued in the terminal.', 11),
      line(
        4,
        'USER_EXPLICIT',
        'USER_INPUT',
        '<USER_REQUEST>Second outside turn</USER_REQUEST>',
        20
      ),
      line(5, 'MODEL', 'PLANNER_RESPONSE', 'Second terminal reply.', 21)
    ].join('\n')}\n`
  )
  const stamp2 = new Date(TEST_NOW + 30_000)
  await utimes(transcript, stamp2, stamp2)
  await harness.refreshAtRest(opened)
  expect(await countDividers()).toBe(1)

  // A new Orca-authored turn followed by another external turn emits a fresh divider.
  await opened.journal.close()
  const live = await harness.openForWrite()
  await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-orca-2',
    prompt: 'Back in Orca',
    reply: 'Handled in Orca.',
    turnIndex: 2
  })
  await live.close()
  await writeFile(
    transcript,
    `${[
      line(0, 'USER_EXPLICIT', 'USER_INPUT', '<USER_REQUEST>Inspect the layout</USER_REQUEST>', 1),
      line(1, 'MODEL', 'PLANNER_RESPONSE', 'Layout looks clean.', 2),
      line(2, 'USER_EXPLICIT', 'USER_INPUT', '<USER_REQUEST>Continue outside</USER_REQUEST>', 10),
      line(3, 'MODEL', 'PLANNER_RESPONSE', 'Continued in the terminal.', 11),
      line(
        4,
        'USER_EXPLICIT',
        'USER_INPUT',
        '<USER_REQUEST>Second outside turn</USER_REQUEST>',
        20
      ),
      line(5, 'MODEL', 'PLANNER_RESPONSE', 'Second terminal reply.', 21),
      line(6, 'USER_EXPLICIT', 'USER_INPUT', '<USER_REQUEST>Back in Orca</USER_REQUEST>', 30),
      line(7, 'MODEL', 'PLANNER_RESPONSE', 'Handled in Orca.', 31),
      line(8, 'USER_EXPLICIT', 'USER_INPUT', '<USER_REQUEST>Third outside turn</USER_REQUEST>', 40),
      line(9, 'MODEL', 'PLANNER_RESPONSE', 'Third terminal reply.', 41)
    ].join('\n')}\n`
  )
  const stamp3 = new Date(TEST_NOW + 50_000)
  await utimes(transcript, stamp3, stamp3)
  const reopened = await harness.openAtRest()
  const finalDividers = (await harness.readItems(reopened.journal)).filter(
    (item) =>
      item.body.kind === 'status' &&
      (item.body.presentation === 'continued-outside' ||
        item.body.presentation === 'continued-outside-rewound')
  )
  expect(finalDividers).toHaveLength(2)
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

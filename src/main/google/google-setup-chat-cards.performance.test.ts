// Guards STA-32140 (#76301): confirming a batch of Google setup cards rewrote the full runs file
// synchronously once per card (plus extra revision bumps and settings notices), and cold Home
// replacement read and parsed the runs file synchronously on the main event loop.
import fs, { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import type { GoogleSetupCardRef } from '../../shared/google/google-setup-card'
import { GOOGLE_SETUP_STEPS } from '../../shared/google/google-setup-run'
import { countIo, expectIoAtScale } from '../../shared/testing/operation-count.test-support'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { GoogleSetupRuns as GoogleSetupRunsStore } from './google-setup-runs'

const harness = vi.hoisted(
  (): {
    runs: GoogleSetupRunsStore | null
    appended: string[]
    onAppend: (() => void) | null
  } => ({
    runs: null,
    appended: [],
    onAppend: null
  })
)

vi.mock('./google-setup-runs', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  googleSetupRuns: () => harness.runs
}))

vi.mock('../native-chat/agent-session-wire/host/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: () => ({
    deps: { store: null },
    captureAgentStartDestination: async (sessionId: string) => ({ sessionId }),
    appendAgentStart: async (
      dest: { sessionId: string },
      line: { messageId: string }
    ): Promise<boolean> => {
      harness.appended.push(`${dest.sessionId}:${line.messageId}`)
      harness.onAppend?.()
      return true
    }
  })
}))

vi.mock('../bots/bot-side-chat-handover', () => ({
  handOverBotChatToHome: async () => undefined
}))

vi.mock('../runtime/orchestration/db/runs/retired-coordinator-runs', () => ({
  retireChatRuns: () => undefined
}))

const { GoogleSetupRuns } = await import('./google-setup-runs')
const { restoreGoogleSetupCard } = await import('./google-setup-chat-cards')
const { handOverReplacedBotChatRuns } = await import('../bots/bot-chat-replacement')

function makeBot(id: string, folderWorkspaceId: string): Bot {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handOverReplacedBotChatRuns reads only bot.id when handover and retirement are mocked.
  return { id, name: 'Ada', folderWorkspaceId } as unknown as Bot
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handOverReplacedBotChatRuns forwards runtime only to mocked handover/retirement helpers.
const fakeRuntime = {} as unknown as OrcaRuntimeService

function waitForAppends(expected: number): Promise<void> {
  if (harness.appended.length >= expected) {
    return Promise.resolve()
  }
  return new Promise((resolve) => {
    harness.onAppend = () => {
      if (harness.appended.length >= expected) {
        harness.onAppend = null
        resolve()
      }
    }
  })
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 8; i += 1) {
    await Promise.resolve()
  }
}

function makeCardBatch(botId: string, runId: string, size: number): GoogleSetupCardRef[] {
  const all: GoogleSetupCardRef[] = [
    { botId, runId, card: 'progress' },
    { botId, runId, card: 'path' },
    ...GOOGLE_SETUP_STEPS.map((step): GoogleSetupCardRef => ({ botId, runId, card: 'step', step }))
  ]
  return all.slice(0, size)
}

function seedRunsFile(filePath: string, count: number): void {
  const runs: Record<string, unknown> = {}
  for (let i = 0; i < count; i += 1) {
    const botId = `other-bot-${i}`
    runs[botId] = {
      id: `run-${i}`,
      botId,
      state: 'running',
      mode: 'guide-browser',
      home: 'owner',
      steps: {},
      answers: {},
      startedAt: 1,
      updatedAt: 1,
      revision: 1
    }
  }
  writeFileSync(filePath, JSON.stringify({ runs }))
}

describe('Google setup runs I/O and batching performance contracts (STA-32140)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    harness.appended = []
    harness.onAppend = null
  })

  afterEach(async () => {
    harness.onAppend = null
    await harness.runs?.settled()
    harness.runs = null
    vi.useRealTimers()
  })

  it('keeps confirmation I/O and notices O(1) as the confirmed card batch grows 10x', async () => {
    const io = countIo()
    try {
      await expectIoAtScale(
        async (size) => {
          const dir = mkdtempSync(join(tmpdir(), 'orca-google-setup-batch-'))
          const runs = new GoogleSetupRuns(() => join(dir, 'runs.json'))
          const started = runs.apply('bot-1', 'owner', {
            action: 'start',
            mode: 'guide-browser',
            home: 'owner'
          })
          const refs = makeCardBatch('bot-1', started.id, size)
          const initial = runs.stampCards('bot-1', 'chat-1', refs)
          runs.rememberCardChats(initial, 'chat-1')
          const replaced = runs.stampCards('bot-1', 'chat-2', refs)
          await runs.settled()
          const stop = runs.onChange(io.wrap('rpc', () => {}))
          return { dir, runs, replaced, stop }
        },
        async ({ runs, replaced }) => {
          runs.rememberCardChats(replaced, 'chat-2')
          await runs.settled()
        },
        {
          n: 1,
          // One durable async write (open tmp + sync dir) and one change notice for 1 or 10 cards.
          ceiling: { fs: 2, rpc: 1, sql: 0 },
          io,
          cleanup: async ({ dir, runs, stop }) => {
            stop()
            await runs.settled()
            rmSync(dir, { recursive: true, force: true })
          }
        }
      )
    } finally {
      io.restore()
    }
  })

  it('delivers a multi-card Home replacement with zero sync fs writes, one notice, and two durable writes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-google-setup-replace-'))
    const runs = new GoogleSetupRuns(() => join(dir, 'runs.json'))
    harness.runs = runs
    const started = runs.apply('bot-1', 'owner', {
      action: 'start',
      mode: 'guide-browser',
      home: 'owner'
    })
    runs.apply('bot-1', 'owner', { action: 'answer', card: 'path', values: ['guide-browser'] })
    runs.apply('bot-1', 'owner', { action: 'answer', card: 'services', values: ['gmail'] })
    runs.apply('bot-1', 'bot', { action: 'need-user', step: 'branding', note: 'Check the box.' })
    const initial = runs.stampCards('bot-1', 'chat-1', [
      { botId: 'bot-1', runId: started.id, card: 'progress' },
      { botId: 'bot-1', runId: started.id, card: 'step', step: 'branding' }
    ])
    runs.rememberCardChats(initial, 'chat-1')
    await runs.settled()

    const io = countIo()
    const writeSyncSpy = vi.spyOn(fs, 'writeFileSync')
    syncBuiltinESMExports()
    const stop = runs.onChange(io.wrap('rpc', () => {}))
    const revisionBefore = runs.get('bot-1')!.revision
    const before = io.read()
    try {
      const appended = waitForAppends(2)
      restoreGoogleSetupCard('chat-2', runs.get('bot-1')!)
      await appended
      await flushMicrotasks()
      await runs.settled()
      // 2 durable writes (1 reservation + 1 batch confirmation) = 4 fs opens, 1 client notice.
      expect(io.delta(before)).toEqual({ fs: 4, rpc: 1, sql: 0 })
      expect(writeSyncSpy).toHaveBeenCalledTimes(0)
      expect(runs.get('bot-1')!.revision).toBe(revisionBefore + 2)
      expect(runs.get('bot-1')?.cardChats).toEqual({
        progress: 'chat-2',
        'step:branding': 'chat-2'
      })
    } finally {
      stop()
      writeSyncSpy.mockRestore()
      syncBuiltinESMExports()
      io.restore()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('loads cold Home replacement asynchronously once for a bot without Google setup across 10x stored bots', async () => {
    const io = countIo()
    const readSyncSpy = vi.spyOn(fs, 'readFileSync')
    syncBuiltinESMExports()
    try {
      await expectIoAtScale(
        (size) => {
          const dir = mkdtempSync(join(tmpdir(), 'orca-google-setup-cold-'))
          const runsPath = join(dir, 'runs.json')
          seedRunsFile(runsPath, size)
          harness.runs = new GoogleSetupRuns(() => runsPath)
          readSyncSpy.mockClear()
          return { dir }
        },
        async () => {
          const bot = makeBot('bot-no-setup', 'ws-1')
          await handOverReplacedBotChatRuns(fakeRuntime, bot, 'chat-old', 'chat-new', 'owner')
          await handOverReplacedBotChatRuns(fakeRuntime, bot, 'chat-new', 'chat-newer', 'owner')
          expect(readSyncSpy).toHaveBeenCalledTimes(0)
        },
        {
          n: 5,
          // One async readFile on the first cold replacement; zero on the second, zero sync reads.
          ceiling: { fs: 1, rpc: 0, sql: 0 },
          io,
          cleanup: ({ dir }) => {
            harness.runs = null
            rmSync(dir, { recursive: true, force: true })
          }
        }
      )
    } finally {
      readSyncSpy.mockRestore()
      syncBuiltinESMExports()
      io.restore()
    }
  })

  it('restores active Google setup cards on cold Home replacement without synchronous disk I/O', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-google-setup-cold-active-'))
    const runsPath = join(dir, 'runs.json')
    writeFileSync(
      runsPath,
      JSON.stringify({
        runs: {
          'bot-with-setup': {
            id: 'run-cold',
            botId: 'bot-with-setup',
            state: 'running',
            mode: 'guide-browser',
            home: 'owner',
            steps: { branding: { status: 'needs-user', at: 2, note: 'Check box.' } },
            answers: {
              path: { values: ['guide-browser'], at: 1 },
              services: { values: ['gmail'], at: 1 }
            },
            cardCopies: { progress: 0, 'step:branding': 0 },
            cardChats: { progress: 'chat-old', 'step:branding': 'chat-old' },
            startedAt: 1,
            updatedAt: 2,
            revision: 4
          }
        }
      })
    )
    const runs = new GoogleSetupRuns(() => runsPath)
    harness.runs = runs
    const io = countIo()
    const readSyncSpy = vi.spyOn(fs, 'readFileSync')
    const writeSyncSpy = vi.spyOn(fs, 'writeFileSync')
    syncBuiltinESMExports()
    const stop = runs.onChange(io.wrap('rpc', () => {}))
    const before = io.read()
    try {
      const appended = waitForAppends(2)
      await handOverReplacedBotChatRuns(
        fakeRuntime,
        makeBot('bot-with-setup', 'ws-2'),
        'chat-old',
        'chat-new',
        'owner'
      )
      await appended
      await flushMicrotasks()
      await runs.settled()
      // 1 async readFile + 1 initial stale-temp readdir + 2 durable writes (4 opens) = 6 fs ops.
      expect(io.delta(before)).toEqual({ fs: 6, rpc: 1, sql: 0 })
      expect(readSyncSpy).toHaveBeenCalledTimes(0)
      expect(writeSyncSpy).toHaveBeenCalledTimes(0)
      expect(harness.appended).toHaveLength(2)
      expect(runs.get('bot-with-setup')?.cardChats).toEqual({
        progress: 'chat-new',
        'step:branding': 'chat-new'
      })
    } finally {
      stop()
      readSyncSpy.mockRestore()
      writeSyncSpy.mockRestore()
      syncBuiltinESMExports()
      io.restore()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

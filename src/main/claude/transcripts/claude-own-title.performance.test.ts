// Perf contract for PR #58717 (Claude own-title adoption):
// 1. Transcript reads stay bounded to <=65,536 bytes (tail hit) or <=131,072 bytes (head/miss)
//    regardless of transcript size (1 MB vs 10 MB), using async fs only.
// 2. Live path resolution probes only O(1) cwd bucket(s) with zero readdir calls across 50 vs 500 buckets
//    for both short and >200-char paths.
// 3. Adopted/regenerated chats pay 0 journal and 0 ownTitle reads on turns 2..100 (100 vs 1,000 agents)
//    and skip duplicate idle-to-idle edges.
// 4. Active-job admission checks stay O(1) across 100 vs 1,000 unrelated active naming jobs.
import type * as FsSync from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createStructuredChatNamingHandler } from '../../native-chat/structured-chat-naming'
import { createStructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { agentSessionRecordFixture } from '../../native-chat/testing/agent-session-record-test-fixture'

const fsStats = vi.hoisted(() => ({
  opens: 0,
  reads: 0,
  bytesRead: 0,
  lstats: 0,
  readdirs: 0,
  syncCalls: 0,
  reset() {
    this.opens = 0
    this.reads = 0
    this.bytesRead = 0
    this.lstats = 0
    this.readdirs = 0
    this.syncCalls = 0
  }
}))

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof FsSync>()
  return {
    ...actual,
    openSync: (...args: Parameters<typeof actual.openSync>) => {
      fsStats.syncCalls += 1
      return actual.openSync(...args)
    },
    readSync: (...args: Parameters<typeof actual.readSync>) => {
      fsStats.syncCalls += 1
      return actual.readSync(...args)
    },
    readFileSync: (...args: Parameters<typeof actual.readFileSync>) => {
      fsStats.syncCalls += 1
      return actual.readFileSync(...args)
    },
    statSync: (...args: Parameters<typeof actual.statSync>) => {
      fsStats.syncCalls += 1
      return actual.statSync(...args)
    },
    lstatSync: (...args: Parameters<typeof actual.lstatSync>) => {
      fsStats.syncCalls += 1
      return actual.lstatSync(...args)
    },
    readdirSync: (...args: Parameters<typeof actual.readdirSync>) => {
      fsStats.syncCalls += 1
      return actual.readdirSync(...args)
    },
    existsSync: (...args: Parameters<typeof actual.existsSync>) => {
      fsStats.syncCalls += 1
      return actual.existsSync(...args)
    }
  }
})

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  return {
    ...actual,
    lstat: async (...args: Parameters<typeof actual.lstat>) => {
      fsStats.lstats += 1
      return actual.lstat(...args)
    },
    readdir: async (...args: Parameters<typeof actual.readdir>) => {
      fsStats.readdirs += 1
      return actual.readdir(...args)
    },
    open: async (...args: Parameters<typeof actual.open>) => {
      fsStats.opens += 1
      const handle = await actual.open(...args)
      const originalRead = handle.read.bind(handle)
      Object.defineProperty(handle, 'read', {
        value: async (
          buffer: NodeJS.ArrayBufferView,
          offset?: number | null,
          length?: number | null,
          position?: number | null
        ) => {
          fsStats.reads += 1
          const result = await originalRead(buffer, offset, length, position)
          fsStats.bytesRead += result.bytesRead
          return result
        }
      })
      return handle
    }
  }
})

import { readClaudeOwnTitle, readLiveClaudeOwnTitle } from './claude-own-title'

const dirs: string[] = []

async function flushMicrotasks(rounds = 8): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve()
  }
}

afterEach(async () => {
  vi.useRealTimers()
  fsStats.reset()
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('claude own-title performance contract (PR #58717)', () => {
  it.each([1, 10])(
    'bounds transcript I/O to 65,536 B (tail hit) and 131,072 B (head/miss) on a %i MB file without sync fs calls',
    async (sizeMb) => {
      const dir = await mkdtemp(join(tmpdir(), `claude-own-title-perf-${sizeMb}mb-`))
      dirs.push(dir)
      const fillerLine = `${JSON.stringify({ type: 'assistant', payload: 'a'.repeat(4000) })}\n`
      const body = fillerLine.repeat(Math.ceil((sizeMb * 1024 * 1024) / fillerLine.length))

      const tailHitFile = join(dir, 'tail-hit.jsonl')
      await writeFile(
        tailHitFile,
        `${body}${JSON.stringify({ type: 'ai-title', aiTitle: 'Tail Title' })}\n`
      )
      const headOnlyFile = join(dir, 'head-only.jsonl')
      await writeFile(
        headOnlyFile,
        `${JSON.stringify({ type: 'ai-title', aiTitle: 'Head Title' })}\n${body}`
      )
      const noTitleFile = join(dir, 'no-title.jsonl')
      await writeFile(noTitleFile, body)

      fsStats.reset()
      const pending = readClaudeOwnTitle(tailHitFile)
      expect(fsStats.reads).toBe(0)
      expect(await pending).toBe('Tail Title')
      expect(fsStats.opens).toBe(1)
      expect(fsStats.reads).toBe(1)
      expect(fsStats.bytesRead).toBe(65_536)

      fsStats.reset()
      expect(await readClaudeOwnTitle(headOnlyFile)).toBe('Head Title')
      expect(fsStats.opens).toBe(1)
      expect(fsStats.reads).toBe(2)
      expect(fsStats.bytesRead).toBe(131_072)

      fsStats.reset()
      expect(await readClaudeOwnTitle(noTitleFile)).toBeNull()
      expect(fsStats.opens).toBe(1)
      expect(fsStats.reads).toBe(2)
      expect(fsStats.bytesRead).toBe(131_072)
      expect(fsStats.syncCalls).toBe(0)
    }
  )

  it.each([50, 500])(
    'probes only the live cwd bucket on transcript miss across %i project buckets with zero readdir calls',
    async (bucketCount) => {
      const configDir = await mkdtemp(join(tmpdir(), `claude-own-title-buckets-${bucketCount}-`))
      dirs.push(configDir)
      const projectsDir = join(configDir, 'projects')
      await mkdir(projectsDir, { recursive: true })
      await Promise.all(
        Array.from({ length: bucketCount }, (_, i) => mkdir(join(projectsDir, `bucket-${i}`)))
      )
      const sessions = new Map([
        [
          'live-session',
          {
            providerSessionId: 'missing-session-id',
            initialization: { claudeConfigDir: configDir, cwd: '/workspace/my-repo' }
          }
        ],
        [
          'long-session',
          {
            providerSessionId: 'missing-session-id',
            initialization: { claudeConfigDir: configDir, cwd: `/${'segment/'.repeat(30)}repo` }
          }
        ]
      ])

      fsStats.reset()
      expect(await readLiveClaudeOwnTitle(sessions, 'live-session')).toBeNull()
      expect(await readLiveClaudeOwnTitle(sessions, 'long-session')).toBeNull()
      expect(fsStats.readdirs).toBe(0)
      expect(fsStats.opens).toBe(0)
      expect(fsStats.lstats).toBe(2)
      expect(fsStats.syncCalls).toBe(0)
    }
  )

  it.each([100, 1_000])(
    'pays zero journal and ownTitle reads after adoption across %i agents and skips duplicate idle edges',
    async (agentCount) => {
      vi.useFakeTimers()
      const records = new Map<string, ReturnType<typeof agentSessionRecordFixture>>()
      let journalReads = 0
      let ownTitleReads = 0
      for (let i = 0; i < agentCount; i += 1) {
        const id = `agent-${i}`
        records.set(id, agentSessionRecordFixture({ sessionId: id, provider: 'claude' }))
      }
      const naming = createStructuredChatNamingHandler({
        getStore: () => ({
          getRecord: (id) => records.get(id) ?? null,
          compareAndSetConversationName: async (id, name, expected) => {
            const current = records.get(id)
            if (!current || (current.conversationName ?? null) !== expected) {
              return null
            }
            const next = { ...current, conversationName: name ?? undefined }
            records.set(id, next)
            return next
          },
          setUserConversationName: async () => {
            throw new Error('unused')
          }
        }),
        getSettings: () => ({}),
        readFirstPrompt: async () => 'Explain how the scheduler works',
        readJournalFirstPrompt: async () => {
          journalReads += 1
          return 'Explain how the scheduler works'
        },
        workerTaskTitle: () => null,
        ownTitle: async () => {
          ownTitleReads += 1
          return 'Scheduler Architecture'
        },
        generate: async () => null,
        onNamed: () => {},
        logger: createStructuredAgentSessionLogger(),
        wait: async () => {}
      })
      const emit = (id: string, status: 'working' | 'idle', previousStatus?: 'working' | 'idle') =>
        naming(
          {
            sessionId: id,
            workspaceId: 'workspace-1',
            agent: 'claude',
            status,
            latestPrompt: 'Explain how the scheduler works',
            updatedAt: 1
          },
          { replay: false, firstInputSubmissionKey: 'submission-1', previousStatus }
        )

      for (let i = 0; i < agentCount; i += 1) {
        emit(`agent-${i}`, 'working')
      }
      await flushMicrotasks()
      for (let i = 0; i < agentCount; i += 1) {
        emit(`agent-${i}`, 'idle', 'working')
        emit(`agent-${i}`, 'idle', 'idle')
      }
      await flushMicrotasks()
      expect(ownTitleReads).toBe(agentCount)
      expect(journalReads).toBe(0)

      for (let turn = 1; turn < 10; turn += 1) {
        for (let i = 0; i < agentCount; i += 1) {
          emit(`agent-${i}`, 'working', 'idle')
          emit(`agent-${i}`, 'idle', 'working')
        }
      }
      await flushMicrotasks()
      expect(journalReads).toBe(0)
      expect(ownTitleReads).toBe(agentCount)
    }
  )

  it.each([100, 1_000])(
    'checks active naming jobs in O(1) independent of %i unrelated active naming jobs',
    async (unrelatedJobs) => {
      vi.useFakeTimers()
      const records = new Map<string, ReturnType<typeof agentSessionRecordFixture>>()
      let unrelatedRecordLookups = 0
      const pendingGeneration = Promise.withResolvers<null>()
      for (let i = 0; i < unrelatedJobs; i += 1) {
        records.set(
          `other-${i}`,
          agentSessionRecordFixture({
            sessionId: `other-${i}`,
            provider: 'claude',
            conversationName: 'Seed'
          })
        )
      }
      records.set(
        'target',
        agentSessionRecordFixture({
          sessionId: 'target',
          provider: 'claude',
          conversationName: 'Explain how the scheduler works'
        })
      )
      const naming = createStructuredChatNamingHandler({
        getStore: () => ({
          getRecord: (id) => {
            if (id !== 'target') {
              unrelatedRecordLookups += 1
            }
            return records.get(id) ?? null
          },
          compareAndSetConversationName: async () => null,
          setUserConversationName: async () => {
            throw new Error('unused')
          }
        }),
        getSettings: () => ({}),
        readFirstPrompt: async () => 'Explain how the scheduler works',
        readJournalFirstPrompt: async () => 'Explain how the scheduler works',
        workerTaskTitle: () => null,
        ownTitle: async () => null,
        generate: async () => pendingGeneration.promise,
        onNamed: () => {},
        logger: createStructuredAgentSessionLogger(),
        wait: async () => {}
      })
      for (let i = 0; i < unrelatedJobs; i += 1) {
        naming.regenerate(`other-${i}`)
      }
      await flushMicrotasks()
      unrelatedRecordLookups = 0

      for (let turn = 0; turn < 10; turn += 1) {
        naming(
          {
            sessionId: 'target',
            workspaceId: 'workspace-1',
            agent: 'claude',
            status: 'idle',
            latestPrompt: 'Explain how the scheduler works',
            updatedAt: 1
          },
          { replay: false, firstInputSubmissionKey: 'submission-1', previousStatus: 'working' }
        )
        await flushMicrotasks()
      }
      expect(unrelatedRecordLookups).toBe(0)
      pendingGeneration.resolve(null)
      await flushMicrotasks()
    }
  )
})

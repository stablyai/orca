import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import type * as Fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import {
  runCodexSessionIndexHeal,
  type CodexSessionIndexHealOptions
} from './codex-session-index-heal'
import { HEAL_FAILED_THREAD_RETRY_INTERVAL_MS } from './codex-session-index-heal-retry-state'
import type {
  CodexSessionIndexHealPaths,
  PendingHealThread
} from './codex-session-index-heal-state'

const fsWrites = vi.hoisted(() => ({ appends: 0, stateWrites: 0, stateReplacements: 0 }))

vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof Fs>()
  return {
    ...fs,
    appendFile: async (...args: Parameters<typeof fs.appendFile>) => {
      fsWrites.appends += 1
      return fs.appendFile(...args)
    },
    writeFile: async (...args: Parameters<typeof fs.writeFile>) => {
      const [path] = args
      if (typeof path === 'string' && /[\\/]index-heal-state\.json(?:\..+\.tmp)?$/.test(path)) {
        fsWrites.stateWrites += 1
      }
      return fs.writeFile(...args)
    },
    rename: async (...args: Parameters<typeof fs.rename>) => {
      const [, path] = args
      if (typeof path === 'string' && path.endsWith('index-heal-state.json')) {
        fsWrites.stateReplacements += 1
      }
      return fs.rename(...args)
    }
  }
})

let root: string | undefined
afterEach(() => {
  fsWrites.appends = 0
  fsWrites.stateWrites = 0
  fsWrites.stateReplacements = 0
  if (root) {
    rmSync(root, { recursive: true, force: true })
    root = undefined
  }
})

function createHealFixture(threadCount: number): {
  paths: CodexSessionIndexHealPaths
  candidates: PendingHealThread[]
} {
  root = mkdtempSync(join(tmpdir(), 'orca-index-heal-'))
  const systemSessionsRoot = join(root, 'codex', 'sessions')
  const stateDir = join(root, 'backfill-state')
  mkdirSync(systemSessionsRoot, { recursive: true })
  mkdirSync(stateDir, { recursive: true })
  const paths: CodexSessionIndexHealPaths = {
    systemSessionsRoot,
    healStatePath: join(stateDir, 'index-heal-state.json')
  }
  const candidates = Array.from({ length: threadCount }, (_, index) => {
    const threadId = `0199a1b2-c3d4-7e5f-8a9b-${index.toString(16).padStart(12, '0')}`
    return {
      threadId,
      rolloutStamp: '2025-01-01T10-00-00',
      rolloutPath: join(systemSessionsRoot, `rollout-2025-01-01T10-00-00-${threadId}.jsonl`)
    }
  })
  return { paths, candidates }
}

const fakeAppServer: CodexSessionIndexHealOptions = {
  interBatchDelayMs: 0,
  readIndexedThreads: async () => ({ kind: 'missing' }),
  isInternalSourceRollout: async () => false,
  buildInvocation: (_codexHomePath, timeoutMs) => ({
    command: 'codex',
    args: [],
    cliPath: null,
    timeoutMs
  }),
  runSession: async (_invocation, body) =>
    body({ request: async () => undefined, notify: () => undefined })
}

// Guards #60849: healing writes zero append-only logs and only writes state when failures occur.
it('heals 600 threads with zero appendFile calls and no state write when all succeed', async () => {
  const { paths, candidates } = createHealFixture(600)

  const summary = await runCodexSessionIndexHeal(paths, candidates, fakeAppServer)

  expect(summary).toMatchObject({ outcome: 'completed', healedThreads: 600 })
  expect(fsWrites).toEqual({ appends: 0, stateWrites: 0, stateReplacements: 0 })
  expect(existsSync(paths.healStatePath)).toBe(false)
})

it('writes index-heal-state.json once atomically when threads fail and skips them until retryAt', async () => {
  const { paths, candidates } = createHealFixture(251)
  const now = 1_700_000_000_000
  let clock = now
  const failedAt = now + 2 * 60 * 60 * 1_000

  const summary = await runCodexSessionIndexHeal(paths, candidates, {
    ...fakeAppServer,
    now: () => clock,
    runSession: async (_invocation, body) => {
      clock = failedAt
      await body({
        request: async () => {
          throw new Error('codex app-server thread/read failed: invalid rollout')
        },
        notify: () => undefined
      })
    }
  })

  expect(summary).toMatchObject({ outcome: 'completed', failedThreads: 251 })
  expect(fsWrites).toEqual({ appends: 0, stateWrites: 1, stateReplacements: 1 })
  expect(existsSync(paths.healStatePath)).toBe(true)
  const saved: unknown = JSON.parse(readFileSync(paths.healStatePath, 'utf-8'))
  expect(saved).toMatchObject({ v: 1 })
  expect(
    Object.keys(
      typeof saved === 'object' &&
        saved !== null &&
        'failed' in saved &&
        typeof saved.failed === 'object' &&
        saved.failed !== null
        ? saved.failed
        : {}
    )
  ).toHaveLength(251)
  expect(saved).toHaveProperty(
    ['failed', candidates[0].threadId, 'retryAt'],
    failedAt + HEAL_FAILED_THREAD_RETRY_INTERVAL_MS
  )

  // The pass-start deadline has passed, but the failure-time deadline is still in the future.
  let spawns = 0
  const retryEarly = await runCodexSessionIndexHeal(paths, candidates, {
    ...fakeAppServer,
    now: () => now + HEAL_FAILED_THREAD_RETRY_INTERVAL_MS + 60_000,
    runSession: async () => {
      spawns += 1
    }
  })
  expect(retryEarly.outcome).toBe('up-to-date')
  expect(spawns).toBe(0)
  expect(fsWrites).toEqual({ appends: 0, stateWrites: 1, stateReplacements: 1 })
})

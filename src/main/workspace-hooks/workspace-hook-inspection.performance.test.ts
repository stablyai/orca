import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as BoundedFileReader from '../../shared/file-content/node-bounded-file-reader'

const readCalls: string[] = []
const blockers: (() => void)[] = []

vi.mock('../../shared/file-content/node-bounded-file-reader', async (importOriginal) => {
  const actual = await importOriginal<typeof BoundedFileReader>()
  return {
    ...actual,
    readNodeFileWithinLimit: async (
      filePath: string,
      maxBytes: number,
      options?: Parameters<typeof actual.readNodeFileWithinLimit>[2]
    ) => {
      readCalls.push(filePath)
      if (filePath.includes('blocker-')) {
        await new Promise<void>((resolve) => {
          blockers.push(resolve)
        })
      }
      return actual.readNodeFileWithinLimit(filePath, maxBytes, options)
    }
  }
})

import {
  beginHookInspectionScope,
  getHookInspectionQueueStats,
  inspectWorkspaceHooks,
  resolveHookInspectionSignal
} from './workspace-hook-inspection'

let dir = ''

beforeEach(async () => {
  readCalls.length = 0
  blockers.length = 0
  dir = await mkdtemp(join(tmpdir(), 'orca-hook-inspect-'))
})

afterEach(async () => {
  while (blockers.length > 0) {
    blockers.shift()?.()
  }
  await rm(dir, { recursive: true, force: true })
})

it('evicts N expired queued approval inspections before disk reads and admits a live successor', async () => {
  const blockerA = join(dir, 'blocker-a')
  const blockerB = join(dir, 'blocker-b')
  const expiredRepo = join(dir, 'expired-repo')
  const liveRepo = join(dir, 'live-repo')
  await Promise.all([blockerA, blockerB, expiredRepo, liveRepo].map((p) => mkdir(p)))
  await writeFile(join(expiredRepo, 'orca.yaml'), 'scripts:\n  archive: echo stale\n')
  await writeFile(join(liveRepo, 'orca.yaml'), 'scripts:\n  archive: echo live\n')

  // Hold both shared inspection permits.
  const holdA = inspectWorkspaceHooks({ path: blockerA, kind: 'git' })
  const holdB = inspectWorkspaceHooks({ path: blockerB, kind: 'git' })
  await vi.waitFor(() => expect(blockers).toHaveLength(2))

  // Enqueue N=20 scoped approval inspections while permits are full.
  const expiredCount = 20
  const scopes = Array.from({ length: expiredCount }, () => beginHookInspectionScope())
  const queued = scopes.map((scope) => {
    const signal = resolveHookInspectionSignal(scope.token)
    expect(signal).toBeInstanceOf(AbortSignal)
    return inspectWorkspaceHooks({ path: expiredRepo, kind: 'git' }, false, signal as AbortSignal)
  })
  expect(getHookInspectionQueueStats()).toEqual({
    pending: expiredCount,
    activeScopes: expiredCount
  })

  // Expire all N outer scopes before permits release; a live successor joins the queue.
  for (const scope of scopes) {
    scope.dispose()
    expect(resolveHookInspectionSignal(scope.token)).toBe('expired')
  }
  const expiredResults = await Promise.all(queued)
  expect(expiredResults.every((result) => result.status === 'error')).toBe(true)

  const liveScope = beginHookInspectionScope()
  const liveSignal = resolveHookInspectionSignal(liveScope.token)
  expect(liveSignal).toBeInstanceOf(AbortSignal)
  const livePromise = inspectWorkspaceHooks(
    { path: liveRepo, kind: 'git' },
    false,
    liveSignal as AbortSignal
  )
  expect(getHookInspectionQueueStats()).toEqual({ pending: 1, activeScopes: 1 })

  // Release both held permits; only the live successor reads orca.yaml.
  while (blockers.length > 0) {
    blockers.shift()?.()
  }
  await Promise.all([holdA, holdB])
  const liveResult = await livePromise
  liveScope.dispose()

  expect(liveResult.status).toBe('ok')
  expect(liveResult.hooks?.scripts.archive).toBe('echo live')
  expect(readCalls.filter((p) => p.includes('expired-repo'))).toHaveLength(0)
  expect(readCalls.filter((p) => p.includes('live-repo'))).toHaveLength(1)
  expect(getHookInspectionQueueStats()).toEqual({ pending: 0, activeScopes: 0 })
})

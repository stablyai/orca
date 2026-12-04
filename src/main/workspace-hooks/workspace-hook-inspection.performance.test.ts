import type * as FsPromises from 'node:fs/promises'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as BoundedFileReader from '../../shared/file-content/node-bounded-file-reader'

const readCalls: string[] = []
const blockers: (() => void)[] = []
const accessBlockers: (() => void)[] = []
const blockerWaiters: { count: number; resolve: () => void }[] = []
const accessBlockerWaiters: { count: number; resolve: () => void }[] = []
let activeMockReads = 0
const idleReadWaiters: (() => void)[] = []

function notifyCount(list: unknown[], waiters: { count: number; resolve: () => void }[]): void {
  for (let i = waiters.length - 1; i >= 0; i -= 1) {
    if (list.length >= waiters[i].count) {
      const [waiter] = waiters.splice(i, 1)
      waiter.resolve()
    }
  }
}

function waitForBlockerCount(count: number): Promise<void> {
  return blockers.length >= count
    ? Promise.resolve()
    : new Promise<void>((resolve) => {
        blockerWaiters.push({ count, resolve })
      })
}

function waitForAccessBlockerCount(count: number): Promise<void> {
  return accessBlockers.length >= count
    ? Promise.resolve()
    : new Promise<void>((resolve) => {
        accessBlockerWaiters.push({ count, resolve })
      })
}

async function waitForMockReadsToSettle(): Promise<void> {
  if (activeMockReads > 0) {
    await new Promise<void>((resolve) => {
      idleReadWaiters.push(resolve)
    })
  }
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve()
  }
}

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  return {
    ...actual,
    access: async (filePath: Parameters<typeof actual.access>[0], mode?: number) => {
      if (String(filePath).includes('access-stall-')) {
        await new Promise<void>((resolve) => {
          accessBlockers.push(resolve)
          notifyCount(accessBlockers, accessBlockerWaiters)
        })
        return
      }
      return actual.access(filePath, mode)
    }
  }
})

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
      activeMockReads += 1
      try {
        if (filePath.includes('access-stall-')) {
          throw Object.assign(new Error('permission denied'), { code: 'EACCES' })
        }
        if (filePath.includes('blocker-')) {
          await new Promise<void>((resolve) => {
            blockers.push(resolve)
            notifyCount(blockers, blockerWaiters)
          })
        }
        return await actual.readNodeFileWithinLimit(filePath, maxBytes, options)
      } finally {
        activeMockReads -= 1
        if (activeMockReads === 0) {
          while (idleReadWaiters.length > 0) {
            idleReadWaiters.shift()?.()
          }
        }
      }
    }
  }
})

import {
  ABORTED_HOOK_INSPECTION,
  beginHookInspectionScope,
  getApprovalHookReadStats,
  getHookInspectionQueueStats,
  inspectWorkspaceHooks,
  readApprovalWorkspaceHookText,
  resolveHookInspectionSignal
} from './workspace-hook-inspection'
import { archiveTrustHash, loadArchiveHooksForRemoval } from './archive-hook-trust-content'
import { parseOrcaYaml } from '../../shared/workspace-setup/orca-yaml'

let dir = ''

beforeEach(async () => {
  readCalls.length = 0
  blockers.length = 0
  accessBlockers.length = 0
  blockerWaiters.length = 0
  accessBlockerWaiters.length = 0
  idleReadWaiters.length = 0
  dir = await mkdtemp(join(tmpdir(), 'orca-hook-inspect-'))
})

afterEach(async () => {
  while (blockers.length > 0) {
    blockers.shift()?.()
  }
  while (accessBlockers.length > 0) {
    accessBlockers.shift()?.()
  }
  await waitForMockReadsToSettle()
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
  await waitForBlockerCount(2)

  // Enqueue N=20 scoped approval inspections while permits are full.
  const expiredCount = 20
  const scopes = Array.from({ length: expiredCount }, () => beginHookInspectionScope())
  const queued = scopes.map((scope) => {
    const signal = resolveHookInspectionSignal(scope.token)
    if (!(signal instanceof AbortSignal)) {
      throw new Error('Expected active AbortSignal for inspection scope')
    }
    return inspectWorkspaceHooks({ path: expiredRepo, kind: 'git' }, false, signal)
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
  if (!(liveSignal instanceof AbortSignal)) {
    throw new Error('Expected active AbortSignal for live inspection scope')
  }
  const livePromise = inspectWorkspaceHooks({ path: liveRepo, kind: 'git' }, false, liveSignal)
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

it('does not let two stalled active inspections block unrelated local removal hook loading', async () => {
  const blockerA = join(dir, 'blocker-stalled-a')
  const blockerB = join(dir, 'blocker-stalled-b')
  const unrelatedRepo = join(dir, 'unrelated-local-repo')
  await Promise.all([blockerA, blockerB, unrelatedRepo].map((p) => mkdir(p)))
  const yaml = 'scripts:\n  archive: echo cleanup\nworktree:\n  sharedDirectories:\n    - .cache\n'
  await writeFile(join(unrelatedRepo, 'orca.yaml'), yaml)

  // Hold both active inspection permits inside stalled filesystem reads, then expire their scopes.
  const scopeA = beginHookInspectionScope()
  const scopeB = beginHookInspectionScope()
  const holdA = inspectWorkspaceHooks({ path: blockerA, kind: 'git' }, false, scopeA.signal)
  const holdB = inspectWorkspaceHooks({ path: blockerB, kind: 'git' }, false, scopeB.signal)
  await waitForBlockerCount(2)
  scopeA.dispose()
  scopeB.dispose()

  const owner = {
    id: 'repo-unrelated',
    path: unrelatedRepo,
    displayName: 'unrelated',
    kind: 'git' as const
  }
  const approvedArchiveHash = archiveTrustHash(owner, parseOrcaYaml(yaml))

  // Approval pre-read and removal hook loading on an unrelated local repo both progress while Settings slots are stalled.
  const [approvalText, pinned, skipped] = await Promise.all([
    readApprovalWorkspaceHookText(unrelatedRepo),
    loadArchiveHooksForRemoval(owner, { runHooks: true, approvedArchiveHash }),
    loadArchiveHooksForRemoval(owner, { runHooks: false })
  ])

  expect(blockers).toHaveLength(2)
  expect(approvalText).toBe(yaml)
  expect(pinned.hooks?.scripts.archive).toBe('echo cleanup')
  expect(pinned.sharedDirectories).toEqual(['.cache'])
  expect(skipped.sharedDirectories).toEqual(['.cache'])

  // Clean up stalled reads after proving unrelated removal progressed without releasing them.
  while (blockers.length > 0) {
    blockers.shift()?.()
  }
  await Promise.all([holdA, holdB])
  await waitForMockReadsToSettle()
  expect(getApprovalHookReadStats()).toEqual({ pending: 0, inFlightReads: 0, inFlightWaiters: 0 })
  expect(getHookInspectionQueueStats()).toEqual({ pending: 0, activeScopes: 0 })
})

it.each([12, 120])(
  'coalesces N=%i cold concurrent same-path approval reads into one read, detaches aborted waiters while stalled, and bounds native reads alongside stalled inspections',
  async (expiredCount) => {
    const blockerA = join(dir, 'blocker-held-a')
    const blockerB = join(dir, 'blocker-held-b')
    const stalledApproval = join(dir, 'blocker-approval-0')
    const coldRepo = join(dir, 'cold-burst-repo')
    const unrelatedRepo = join(dir, 'unrelated-after-burst')
    await Promise.all(
      [blockerA, blockerB, stalledApproval, coldRepo, unrelatedRepo].map((p) => mkdir(p))
    )
    const yaml = 'scripts:\n  archive: echo done\n'
    await Promise.all([
      writeFile(join(coldRepo, 'orca.yaml'), yaml),
      writeFile(join(unrelatedRepo, 'orca.yaml'), yaml)
    ])

    // Cold same-path burst registers before admission and performs exactly one disk read.
    const coldResults = await Promise.all(
      Array.from({ length: expiredCount }, () => readApprovalWorkspaceHookText(coldRepo))
    )
    expect(coldResults.every((text) => text === yaml)).toBe(true)
    expect(readCalls.filter((p) => p.includes('cold-burst-repo'))).toHaveLength(1)
    expect(getApprovalHookReadStats()).toEqual({ pending: 0, inFlightReads: 0, inFlightWaiters: 0 })

    const holdA = inspectWorkspaceHooks({ path: blockerA, kind: 'git' })
    const holdB = inspectWorkspaceHooks({ path: blockerB, kind: 'git' })
    await waitForBlockerCount(2)

    // N expired approvals targeting an already-stalled inspection path coalesce with 0 extra native reads and detach waiters while stalled.
    const samePathControllers = Array.from({ length: expiredCount }, () => new AbortController())
    const samePathReads = samePathControllers.map((c) =>
      readApprovalWorkspaceHookText(blockerA, c.signal)
    )
    expect(readCalls.filter((p) => p.includes('blocker-held-a'))).toHaveLength(1)
    expect(getApprovalHookReadStats().inFlightWaiters).toBe(expiredCount)
    for (const c of samePathControllers) {
      c.abort()
    }
    const samePathSettled = await Promise.allSettled(samePathReads)
    expect(samePathSettled.every((r) => r.status === 'rejected')).toBe(true)
    expect(getApprovalHookReadStats().inFlightWaiters).toBe(0)

    // N expired approvals across distinct stalled paths admit at most 1 active approval read (2 + 1 = 3 total) and detach waiters while stalled.
    const distinctControllers = Array.from({ length: expiredCount }, () => new AbortController())
    const distinctReads = distinctControllers.map((c, index) =>
      readApprovalWorkspaceHookText(join(dir, `blocker-approval-${index}`), c.signal)
    )
    await waitForBlockerCount(3)
    expect(getApprovalHookReadStats().pending).toBe(expiredCount - 1)
    for (const c of distinctControllers) {
      c.abort()
    }
    const distinctSettled = await Promise.allSettled(distinctReads)
    expect(distinctSettled.every((r) => r.status === 'rejected')).toBe(true)
    expect(readCalls.filter((p) => p.includes('blocker-approval-'))).toHaveLength(1)
    expect(getApprovalHookReadStats()).toMatchObject({ pending: 0, inFlightWaiters: 0 })

    // Unrelated local removal still progresses while all 3 stalled native reads remain held.
    const owner = {
      id: 'repo-unrelated-burst',
      path: unrelatedRepo,
      displayName: 'unrelated-burst',
      kind: 'git' as const
    }
    const loaded = await loadArchiveHooksForRemoval(owner, {
      runHooks: true,
      approvedArchiveHash: archiveTrustHash(owner, parseOrcaYaml(yaml))
    })
    expect(blockers).toHaveLength(3)
    expect(loaded.hooks?.scripts.archive).toBe('echo done')

    while (blockers.length > 0) {
      blockers.shift()?.()
    }
    await Promise.all([holdA, holdB])
    await waitForMockReadsToSettle()
    expect(getApprovalHookReadStats()).toEqual({
      pending: 0,
      inFlightReads: 0,
      inFlightWaiters: 0
    })
    expect(getHookInspectionQueueStats()).toEqual({ pending: 0, activeScopes: 0 })
  }
)

it('keeps hookInspectionSlots charged through the non-absence error fallback access() probe', async () => {
  const stallA = join(dir, 'access-stall-a')
  const stallB = join(dir, 'access-stall-b')
  const waitingRepo = join(dir, 'waiting-after-access-stall')
  await Promise.all([stallA, stallB, waitingRepo].map((p) => mkdir(p)))
  await writeFile(join(waitingRepo, 'orca.yaml'), 'scripts:\n  archive: echo after-access\n')

  const inspectA = inspectWorkspaceHooks({ path: stallA, kind: 'git' })
  const inspectB = inspectWorkspaceHooks({ path: stallB, kind: 'git' })
  await waitForAccessBlockerCount(2)

  // Both inspection slots remain held while access() is stalled, so a third inspection must queue.
  const waitingPromise = inspectWorkspaceHooks({ path: waitingRepo, kind: 'git' })
  expect(getHookInspectionQueueStats().pending).toBe(1)
  expect(readCalls.filter((p) => p.includes('waiting-after-access-stall'))).toHaveLength(0)

  while (accessBlockers.length > 0) {
    accessBlockers.shift()?.()
  }
  const [resA, resB, resWaiting] = await Promise.all([inspectA, inspectB, waitingPromise])
  expect(resA).toMatchObject({ status: 'ok', hasHooks: true, hooks: null })
  expect(resB).toMatchObject({ status: 'ok', hasHooks: true, hooks: null })
  expect(resWaiting).toMatchObject({ status: 'ok', hasHooks: true })
  expect(resWaiting.hooks?.scripts.archive).toBe('echo after-access')
  expect(getHookInspectionQueueStats()).toEqual({ pending: 0, activeScopes: 0 })
  expect(getApprovalHookReadStats()).toEqual({ pending: 0, inFlightReads: 0, inFlightWaiters: 0 })
})

it('returns ABORTED_HOOK_INSPECTION rather than status ok with null hooks when joining an already-aborted in-flight read', async () => {
  const abortedRepo = join(dir, 'blocker-aborted-join')
  await mkdir(abortedRepo)
  await writeFile(join(abortedRepo, 'orca.yaml'), 'scripts:\n  archive: echo secret\n')

  const scope = beginHookInspectionScope()
  const first = inspectWorkspaceHooks({ path: abortedRepo, kind: 'git' }, false, scope.signal)
  await waitForBlockerCount(1)
  scope.dispose()
  expect(await first).toEqual(ABORTED_HOOK_INSPECTION)

  // While the aborted shared read is still stalled in flight, a live caller joining it must not receive status ok with hooks null.
  const second = await inspectWorkspaceHooks({ path: abortedRepo, kind: 'git' })
  expect(second).toEqual(ABORTED_HOOK_INSPECTION)

  while (blockers.length > 0) {
    blockers.shift()?.()
  }
  await waitForMockReadsToSettle()
  expect(getApprovalHookReadStats()).toEqual({ pending: 0, inFlightReads: 0, inFlightWaiters: 0 })
  expect(getHookInspectionQueueStats()).toEqual({ pending: 0, activeScopes: 0 })
})

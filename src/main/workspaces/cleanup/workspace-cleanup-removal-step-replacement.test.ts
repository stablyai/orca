import { randomBytes } from 'node:crypto'
import { link, lstat, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { getDefaultWorkspaceCleanupRules } from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import type { WorkspaceCleanupRunRow } from '../../../shared/workspace-cleanup/workspace-cleanup-run'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type * as WorkerEntryPath from '../../worker-threads/worker-thread-entry-path'
import type * as WorkspaceSpaceWorker from '../space-analysis/workspace-space-scan-worker-client'
import type { RemoveWorktreeResult } from '../../../shared/worktree/create-types'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import { summarizeWorkspaceCleanupRun } from './workspace-cleanup-run-summary'
import type * as WorkspaceCleanupRunEvidence from './workspace-cleanup-run-evidence'
import type { WorkspaceCleanupWorkspace } from './workspace-cleanup-run-evidence'
import { partitionDecidedWorkspaceCleanups } from './workspace-cleanup-enabled-rules'

const { collectWorkspacesMock } = vi.hoisted(() => ({
  collectWorkspacesMock: vi.fn()
}))

vi.mock('./workspace-cleanup-run-evidence', async (importOriginal) => {
  const actual = await importOriginal<typeof WorkspaceCleanupRunEvidence>()
  return {
    ...actual,
    collectWorkspaceCleanupWorkspaces: collectWorkspacesMock
  }
})

vi.mock('./workspace-cleanup-terminal-activity', () => ({
  readWorkspaceCleanupTerminalActivity: async () => 'idle'
}))

let bundleRoot: string
const { measurementStarting } = vi.hoisted(() => ({ measurementStarting: vi.fn() }))
vi.mock('../../worker-threads/worker-thread-entry-path', async (importOriginal) => ({
  ...(await importOriginal<typeof WorkerEntryPath>()),
  resolveWorkerThreadEntryPath: (_layout: unknown, filename: string) => join(bundleRoot, filename)
}))
vi.mock('../space-analysis/workspace-space-scan-worker-client', async (importOriginal) => {
  const actual = await importOriginal<typeof WorkspaceSpaceWorker>()
  return {
    ...actual,
    measureWorkspaceReclaimableSizeViaWorker: async (
      ...args: Parameters<typeof actual.measureWorkspaceReclaimableSizeViaWorker>
    ) => {
      await measurementStarting(...args)
      return actual.measureWorkspaceReclaimableSizeViaWorker(...args)
    }
  }
})

import { removeWorkspacesForCleanup } from './workspace-cleanup-removal-step'

let fixtureRoot: string
let checkout: string

beforeAll(async () => {
  bundleRoot = await mkdtemp(join(tmpdir(), 'orca-cleanup-worker-'))
  await build({
    entryPoints: [
      resolve('src/main/workspaces/space-analysis/workspace-space-scan-worker-entry.ts')
    ],
    outfile: join(bundleRoot, 'workspace-space-scan-worker-entry.js'),
    bundle: true,
    platform: 'node',
    format: 'cjs'
  })
})
afterAll(() => rm(bundleRoot, { recursive: true, force: true }))

beforeEach(async () => {
  measurementStarting.mockReset()
  fixtureRoot = await mkdtemp(join(tmpdir(), 'orca-cleanup-checkout-'))
  checkout = join(fixtureRoot, 'checkout')
  await mkdir(checkout)
})
afterEach(() => rm(fixtureRoot, { recursive: true, force: true }))

async function runCleanup(
  removeManagedWorktree: (selector: string) => Promise<RemoveWorktreeResult>,
  wasReplaced?: () => boolean,
  count = 1,
  candidates?: readonly { path: string; folder?: string }[]
) {
  const worktreeId = `repo-1::${checkout}`
  const ref = {
    worktreeId,
    repoId: 'repo-1',
    repoName: 'repo',
    displayName: 'checkout',
    branch: 'feature',
    path: checkout
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture provides all fields read by decideWorkspaceCleanups and removeWorkspacesForCleanup.
  const workspace = {
    ref,
    identity: worktreeId,
    folderSiblings: [],
    repo: { id: 'repo-1', path: fixtureRoot, displayName: 'repo', badgeColor: '', addedAt: 0 },
    removing: false,
    paneAgentStates: new Map(),
    input: {
      reasons: ['merged'],
      blockers: [],
      lastActivityAt: 0,
      git: {
        checkedAt: 1_800_000_000_000,
        clean: true,
        merge: { state: 'merged', via: 'git' }
      }
    },
    policy: {
      enabled: true,
      rules: {
        ...getDefaultWorkspaceCleanupRules(),
        merged: { enabled: true, afterMinutes: 0 }
      }
    },
    readPairedFolderChildren: async () => new Map(),
    findPairedHeldFolders: async () => new Set<string>()
  } as unknown as WorkspaceCleanupWorkspace

  const group = candidates?.map(({ path, folder }) => ({
    ...workspace,
    ref: { ...ref, path, worktreeId: `${ref.repoId}::${path}` },
    identity: `${ref.repoId}::${path}`,
    localFolderKey: folder ?? null
  }))
  collectWorkspacesMock.mockImplementation(
    async (target: { folderKey?: string; worktreeId?: string }) => {
      const checked = group
        ? group.filter((member) =>
            target.folderKey
              ? member.localFolderKey === target.folderKey
              : member.ref.worktreeId === target.worktreeId
          )
        : [workspace]
      return checked.map((member) =>
        wasReplaced?.() && (!group || member === group[2])
          ? { ...member, input: { ...member.input, reasons: [] } }
          : member
      )
    }
  )

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: removeWorkspacesForCleanup only calls removeManagedWorktree and getExistingOrchestrationDb here.
  const runtime = {
    getExistingOrchestrationDb: () => null,
    removeManagedWorktree
  } as unknown as OrcaRuntimeService

  const { removals } = partitionDecidedWorkspaceCleanups(
    (group ?? Array.from({ length: count }, () => workspace)).map((candidate) => ({
      workspace: candidate,
      ref: { ...candidate.ref, sizeBytes: 1_000_000 },
      evaluation: { action: 'delete', reason: 'merged' }
    }))
  )
  const results = await removeWorkspacesForCleanup({
    runtime,
    store: partialRuntimeStore({ getGitHubCache: () => ({ pr: {}, issue: {} }) }),
    globalRules: () => ({
      ...getDefaultWorkspaceCleanupRules(),
      merged: { enabled: true, afterMinutes: 0 }
    }),
    removals,
    now: () => 1_800_000_000_000,
    readAutomationIndex: () => ({
      automationsById: new Map(),
      getRun: () => undefined,
      recurringTargetWorktreeIds: new Set()
    })
  })

  const rows: WorkspaceCleanupRunRow[] = results.map(({ ref: rowRef, reason, outcome }) => ({
    ...rowRef,
    reason,
    ...outcome
  }))
  return summarizeWorkspaceCleanupRun({
    id: 'run-1',
    trigger: 'run-now',
    startedAt: 1,
    finishedAt: 2,
    rows
  })
}

it('reports reclaimed blocks once and leaves shared package storage and symlink targets intact', async () => {
  const kept = join(fixtureRoot, 'kept')
  const nodeModules = join(checkout, 'node_modules')
  const virtualStore = join(nodeModules, '.pnpm')
  const manifest = join(nodeModules, '.modules.yaml')
  const payload = join(checkout, 'payload')
  const internalLink = join(checkout, 'internal-link')
  const externalLink = join(kept, 'external-link')
  await mkdir(kept)
  await mkdir(virtualStore, { recursive: true })
  await writeFile(manifest, `storeDir: ${JSON.stringify(kept)}\nvirtualStoreDir: .pnpm\n`)
  await writeFile(payload, randomBytes(32 * 1024))
  await writeFile(internalLink, randomBytes(64 * 1024))
  await link(internalLink, join(checkout, 'another-internal-link'))
  await writeFile(externalLink, randomBytes(128 * 1024))
  await link(externalLink, join(checkout, 'external-link'))
  await link(externalLink, join(virtualStore, 'package-import'))
  await symlink(kept, join(checkout, 'link-to-kept'), 'junction')

  const allocations = await Promise.all(
    [checkout, nodeModules, manifest, payload, internalLink].map((path) => lstat(path))
  )
  const expected = allocations.reduce(
    (bytes, stat) => bytes + (stat.blocks >= 0 ? stat.blocks * 512 : stat.size),
    0
  )
  expect(expected).toBeGreaterThanOrEqual(96 * 1024)

  const run = await runCleanup(async () => {
    await rm(checkout, { recursive: true })
    return {}
  })
  expect(run.rows[0]).toMatchObject({ outcome: 'removed', sizeBytes: expected })
  expect(run.freedBytes).toBe(expected)
  await expect(lstat(checkout)).rejects.toMatchObject({ code: 'ENOENT' })
  expect((await lstat(externalLink)).size).toBe(128 * 1024)
})

it('completes removal and leaves the size unknown when measurement cannot inspect the checkout', async () => {
  const nodeModules = join(checkout, 'node_modules')
  await mkdir(nodeModules)
  await writeFile(join(nodeModules, '.modules.yaml'), 'storeDir: [')
  await writeFile(join(checkout, 'payload'), randomBytes(16 * 1024))

  const run = await runCleanup(async () => {
    await rm(checkout, { recursive: true })
    return {}
  })
  expect(run.rows[0]).toMatchObject({ outcome: 'removed' })
  expect(run.rows[0]).not.toHaveProperty('sizeBytes')
  expect(run.freedBytes).toBe(0)
  await expect(lstat(checkout)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('measures node_modules without a pnpm manifest', async () => {
  const nodeModules = join(checkout, 'node_modules')
  await mkdir(nodeModules)
  await writeFile(join(nodeModules, 'payload'), randomBytes(16 * 1024))
  const run = await runCleanup(async () => {
    await rm(checkout, { recursive: true })
    return {}
  })
  expect(run.rows[0]).toMatchObject({ outcome: 'removed' })
  expect(run.freedBytes).toBeGreaterThanOrEqual(16 * 1024)
})

it('does not report measured bytes if a replacement checkout kept the workspace', async () => {
  await writeFile(join(checkout, 'payload'), randomBytes(16 * 1024))

  const run = await runCleanup(async () => ({ replacementCheckoutAtPath: true }))
  expect(run.counts).toEqual({ removed: 0, archived: 0, kept: 0, failed: 1 })
  expect(run.rows[0]).toMatchObject({
    outcome: 'failed',
    reason: 'merged',
    error: 'A replacement checkout appeared at this path, so the workspace was kept.'
  })
  expect(run.rows[0]).not.toHaveProperty('sizeBytes')
  expect(run.freedBytes).toBe(0)
})

it('keeps a replacement discovered by the eligibility recheck after measurement', async () => {
  let replaced = false
  measurementStarting.mockImplementationOnce(async () => {
    await rm(checkout, { recursive: true })
    await mkdir(checkout)
    await writeFile(join(checkout, 'replacement'), 'new checkout')
    replaced = true
  })
  const run = await runCleanup(
    async () => {
      await rm(checkout, { recursive: true })
      return {}
    },
    () => replaced
  )

  expect(run.rows[0]).toMatchObject({ outcome: 'kept', keptOnRecheck: true })
  expect(run.freedBytes).toBe(0)
  expect((await lstat(join(checkout, 'replacement'))).size).toBe(12)
})

it('rechecks an interleaved folder after measuring candidates in other folders', async () => {
  const between = join(fixtureRoot, 'between')
  const sibling = join(fixtureRoot, 'sibling')
  await mkdir(between)
  await mkdir(sibling)
  let replaced = false
  measurementStarting.mockImplementation(async (path: string) => {
    if (path === between) {
      await writeFile(join(sibling, '.env'), 'keep me')
      replaced = true
    }
  })
  const run = await runCleanup(
    async (selector) => {
      const path = selector.slice('id:repo-1::'.length)
      await rm(path, { recursive: true })
      return {}
    },
    () => replaced,
    1,
    [
      { path: checkout, folder: 'folder-a' },
      { path: between },
      { path: sibling, folder: 'folder-a' }
    ]
  )
  expect(run.counts).toEqual({ removed: 1, archived: 0, kept: 2, failed: 0 })
  expect((await lstat(join(sibling, '.env'))).size).toBe(7)
})

it('counts an allocation when the last hard link is removed by a later independent candidate', async () => {
  const second = join(fixtureRoot, 'second')
  await mkdir(second)
  const firstLink = join(checkout, 'payload')
  await writeFile(firstLink, randomBytes(64 * 1024))
  await link(firstLink, join(second, 'last-link'))
  const [firstDir, secondDir, file] = await Promise.all(
    [checkout, second, firstLink].map((path) => lstat(path))
  )
  const expected = [firstDir, secondDir, file].reduce(
    (total, stat) => total + (stat.blocks >= 0 ? stat.blocks * 512 : stat.size),
    0
  )
  const run = await runCleanup(
    async (selector) => {
      const path = selector.slice('id:repo-1::'.length)
      await rm(path, { recursive: true })
      return {}
    },
    undefined,
    1,
    [{ path: checkout }, { path: second }]
  )
  expect(run.counts.removed).toBe(2)
  expect(run.freedBytes).toBe(expected)
})

it('reports nested checkout bytes once when a folder recheck needs both measurements first', async () => {
  const nested = join(checkout, 'nested')
  const payload = join(nested, 'payload')
  await mkdir(nested)
  await writeFile(payload, randomBytes(64 * 1024))
  const allocations = await Promise.all([nested, payload].map((path) => lstat(path)))
  const expected = allocations.reduce(
    (total, stat) => total + (stat.blocks >= 0 ? stat.blocks * 512 : stat.size),
    0
  )
  const run = await runCleanup(
    async (selector) => {
      const path = selector.slice('id:repo-1::'.length)
      await rm(path, { recursive: true })
      return {}
    },
    undefined,
    1,
    [
      { path: nested, folder: 'folder-a' },
      { path: checkout, folder: 'folder-a' }
    ]
  )
  expect(run.counts.removed).toBe(2)
  expect(run.freedBytes).toBe(expected)
})

it.each([750, 7_500])(
  'continues %i removals when the measurement budget is exhausted',
  async (count) => {
    let clock = 0
    let measurements = 0
    const monotonic = vi.spyOn(performance, 'now').mockImplementation(() => clock)
    try {
      measurementStarting.mockImplementation(() => {
        clock += 2_500
        measurements += 1
      })
      const run = await runCleanup(async () => ({}), undefined, count)
      expect(run.counts.removed).toBe(count)
      expect(measurements).toBe(4)
    } finally {
      monotonic.mockRestore()
    }
  }
)

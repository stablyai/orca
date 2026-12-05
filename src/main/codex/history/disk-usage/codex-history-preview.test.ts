import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
  utimesSync
} from 'node:fs'
import type * as fsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { previewCodexHistory } from './codex-history-preview'
import type { CodexHistoryPreviewRequest } from './codex-history-disk-usage-worker-protocol'

const held = vi.hoisted(
  (): {
    started: string[]
    block: { path: string; ready: () => void; release: Promise<void> } | null
  } => ({
    started: [],
    block: null
  })
)
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof fsPromises>()
  return {
    ...fs,
    lstat: async (...args: Parameters<typeof fs.lstat>) => {
      const path = String(args[0])
      held.started.push(path)
      if (held.block?.path === path) {
        held.block.ready()
        await held.block.release
      }
      return fs.lstat(...args)
    }
  }
})

let root: string | undefined
afterEach(() => {
  if (root) {
    rmSync(root, { recursive: true, force: true })
  }
  held.block = null
  held.started.length = 0
})

function fixture(): CodexHistoryPreviewRequest {
  root = mkdtempSync(join(tmpdir(), 'orca-codex-preview-'))
  const home = join(root, '.codex')
  const workspaces = join(root, 'workspaces')
  mkdirSync(workspaces)
  mkdirSync(join(home, 'thread-writer-locks'), { recursive: true })
  return {
    listed: [],
    parents: [workspaces],
    accountRoots: [join(root, 'accounts')],
    primaryHome: home,
    systemHome: home,
    managedHome: join(root, 'managed'),
    cancelled: new Int32Array(new SharedArrayBuffer(4)),
    budget: { maxEntries: 100, timeMs: 10_000 }
  }
}

const id = (number: number): string => `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`

function rollout(
  request: CodexHistoryPreviewRequest,
  number: number,
  options?: { base?: number; live?: boolean }
) {
  const path = join(
    request.primaryHome,
    'sessions',
    '2025',
    '09',
    '01',
    `rollout-2025-09-01T01-00-00-${id(number)}.jsonl`
  )
  const cwd = join(request.parents[0], `gone-${number}`)
  mkdirSync(dirname(path), { recursive: true })
  const header = {
    id: id(number),
    session_id: id(number),
    timestamp: '2025-09-01T01:00:00.000Z',
    cwd,
    originator: 'codex_cli_rs',
    cli_version: '0.172.0',
    ...(options?.base ? { history_base: { thread_id: id(options.base) } } : {})
  }
  writeFileSync(
    path,
    [
      JSON.stringify({ type: 'session_meta', payload: header }),
      JSON.stringify({ type: 'event_msg', payload: { text: 'p'.repeat(12_000) } }),
      JSON.stringify({ type: 'turn_context', payload: { cwd } }),
      ''
    ].join('\n')
  )
  if (!options?.live) {
    const old = new Date('2025-09-01T01:00:00.000Z')
    utimesSync(path, old, old)
  }
  return { bytes: statSync(path).blocks * 512, path }
}

it.skipIf(process.platform === 'win32')(
  'yields no freeable figure when a capped inventory can hide a fresh fork',
  async () => {
    const request = fixture()
    rollout(request, 1)
    rollout(request, 2, { base: 1, live: true })
    request.budget.maxEntries = 4
    expect(await previewCodexHistory(request, 10, 1)).toEqual({
      status: 'large',
      freeableBytes: 0
    })
  }
)

it.skipIf(process.platform === 'win32')(
  'returns a verified subtotal and excludes live fork ancestors',
  async () => {
    const request = fixture()
    // Both possible winners have the same allocation. Directory order is up to the filesystem.
    const { bytes } = rollout(request, 1)
    rollout(request, 2)
    rollout(request, 3)
    rollout(request, 4, { base: 3, live: true })
    expect(await previewCodexHistory(request, 10, 1)).toEqual({
      status: 'large',
      freeableBytes: bytes * 2
    })
    // At most one proven candidate can be tallied. A skipped parent does not use that slot.
    expect(await previewCodexHistory(request, 1, 1)).toEqual({
      status: 'large',
      freeableBytes: bytes
    })
  }
)

it.skipIf(process.platform === 'win32')(
  'admits no next catalog read after cancellation during a stalled lstat',
  async () => {
    const request = fixture()
    rollout(request, 1)
    const first = join(request.parents[0], 'first')
    const next = join(request.parents[0], 'next')
    request.listed.push(first, next)
    mkdirSync(first)
    mkdirSync(next)
    const started = Promise.withResolvers<void>()
    const released = Promise.withResolvers<void>()
    held.block = { path: first, ready: started.resolve, release: released.promise }
    const running = previewCodexHistory(request, 10, 1)
    await started.promise
    Atomics.store(request.cancelled, 0, 1)
    released.resolve()
    await running
    expect(held.started).toEqual([first])
  }
)

it.skipIf(process.platform === 'win32')(
  'discards the subtotal if a claimed symlink moves after catalog preparation',
  async () => {
    const request = fixture()
    rollout(request, 1)
    const parent = request.parents[0]
    const live = join(parent, 'live')
    const link = join(dirname(parent), 'listed')
    mkdirSync(live)
    symlinkSync(live, link)
    request.listed.push(link)
    const started = Promise.withResolvers<void>()
    const released = Promise.withResolvers<void>()
    held.block = { path: join(parent, '.git'), ready: started.resolve, release: released.promise }
    const running = previewCodexHistory(request, 10, 1)
    await started.promise
    unlinkSync(link)
    symlinkSync(join(parent, 'gone-1'), link)
    released.resolve()
    expect(await running).toEqual({ status: 'large', freeableBytes: 0 })
  }
)

it.skipIf(process.platform === 'win32')(
  'discards a former workspace parent when its configured alias moves',
  async () => {
    const request = fixture()
    rollout(request, 1)
    const original = request.parents[0]
    const alias = join(dirname(original), 'configured-workspace-parent')
    const replacement = join(dirname(original), 'other-parent')
    mkdirSync(join(replacement, 'gone-1'), { recursive: true })
    symlinkSync(original, alias)
    request.parents[0] = alias
    const began = Promise.withResolvers<void>()
    const finish = Promise.withResolvers<void>()
    held.block = { path: join(original, 'gone-1'), ready: began.resolve, release: finish.promise }
    const running = previewCodexHistory(request, 10, 1)
    await began.promise
    unlinkSync(alias)
    symlinkSync(replacement, alias)
    finish.resolve()
    expect(await running).toEqual({ status: 'large', freeableBytes: 0 })
  }
)

it.skipIf(process.platform === 'win32')(
  'keeps bytes protected by writer locks with noncanonical case',
  async () => {
    const request = fixture()
    const { bytes } = rollout(request, 1)
    rollout(request, 2)
    writeFileSync(join(request.primaryHome, 'thread-writer-locks', `${id(2)}.LOCK`), '')
    expect(await previewCodexHistory(request, 10, 1)).toEqual({
      status: 'large',
      freeableBytes: bytes
    })
  }
)

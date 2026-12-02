import { existsSync, mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type * as NodeFs from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanUpCodexAccountCopies } from './codex-account-copies-cleanup'
import { runCodexAccountCopiesRequest } from './codex-account-copies-requests'
import { stopCopiesWorker, type CodexAccountCopiesWorker } from './codex-account-copies-worker'
import { addKeptCopies, foldKeptCopies, readKeptCopies } from './codex-account-copies-kept'

const fsHook = vi.hoisted(() => {
  const hook: { beforeReadFile?: (path: string) => void } = {}
  return hook
})

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>()
  function readFileSync(...args: Parameters<typeof actual.readFileSync>) {
    fsHook.beforeReadFile?.(String(args[0]))
    return actual.readFileSync(...args)
  }
  const fs = { ...actual, readFileSync }
  return { ...fs, default: fs }
})

const REL = '2026/11/20/rollout-2026-11-20T10-00-00-0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b.jsonl'
const LINE_1 = '{"type":"session_meta"}\n'

let root: string
let home: string
let store: string

function put(path: string, content: string): string {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content)
  return path
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-codex-copies-limits-'))
  home = join(root, 'codex-accounts', 'acct-1', 'home')
  store = join(root, 'codex')
  mkdirSync(home, { recursive: true })
  writeFileSync(join(home, '.orca-managed-home'), 'acct-1\n')
})

afterEach(() => {
  fsHook.beforeReadFile = undefined
  rmSync(root, { recursive: true, force: true })
})

describe('codex account copies cancellation and notes limits', () => {
  it('skips pacing waits after cancellation so stopCopiesWorker returns promptly', async () => {
    put(join(store, 'sessions', REL), LINE_1)
    const copy = put(join(home, 'sessions.orca-profile-merge', REL), LINE_1)

    const pauses: number[] = []
    let stopped = false
    let markTrashStarted!: () => void
    const trashStarted = new Promise<void>((resolve) => {
      markTrashStarted = resolve
    })
    let resolveTrash!: (value: { ok: false; message: string }) => void
    const worker1: CodexAccountCopiesWorker = {
      call: async (request) => {
        if (request.op === 'trash') {
          markTrashStarted()
          return new Promise((resolve) => {
            resolveTrash = resolve
          })
        }
        return runCodexAccountCopiesRequest(
          request,
          async () => ({ stillHeld: () => true, release: async () => {} }),
          async () => 'ok'
        )
      },
      stop: async () => {
        stopped = true
        resolveTrash?.({ ok: false, message: 'Codex account copies cleanup stopped' })
      }
    }
    const run1 = cleanUpCodexAccountCopies({
      homes: [home],
      storeHome: store,
      platform: 'darwin',
      managedAccountsRoot: join(root, 'codex-accounts'),
      moveOutcome: () => 'moved',
      shouldStop: () => stopped,
      findOpen: async () => new Set(),
      findAcl: async () => new Set(),
      random: () => 0.5,
      pause: async (ms) => {
        pauses.push(ms)
      },
      worker: worker1
    })
    await trashStarted
    await stopCopiesWorker(worker1, run1, 12_000)
    expect(pauses).toEqual([])
    expect(existsSync(copy)).toBe(true)

    const stopRun = new AbortController()
    let stopped2 = false
    let markTrashStarted2!: () => void
    const trashStarted2 = new Promise<void>((resolve) => {
      markTrashStarted2 = resolve
    })
    let resolveTrash2!: (value: { ok: false; message: string }) => void
    const worker2: CodexAccountCopiesWorker = {
      call: async (request) => {
        if (request.op === 'trash') {
          markTrashStarted2()
          return new Promise((resolve) => {
            resolveTrash2 = resolve
          })
        }
        return runCodexAccountCopiesRequest(
          request,
          async () => ({ stillHeld: () => true, release: async () => {} }),
          async () => 'ok'
        )
      },
      stop: async () => {
        stopped2 = true
        stopRun.abort()
        resolveTrash2?.({ ok: false, message: 'Codex account copies cleanup stopped' })
      }
    }
    const run2 = cleanUpCodexAccountCopies({
      homes: [home],
      storeHome: store,
      platform: 'darwin',
      managedAccountsRoot: join(root, 'codex-accounts'),
      moveOutcome: () => 'moved',
      shouldStop: () => stopped2,
      stopSignal: stopRun.signal,
      findOpen: async () => new Set(),
      findAcl: async () => new Set(),
      random: () => 0.5,
      worker: worker2
    })
    await trashStarted2
    const startedAt = performance.now()
    await stopCopiesWorker(worker2, run2, 12_000)
    expect(performance.now() - startedAt).toBeLessThan(50)
    expect(existsSync(copy)).toBe(true)
  })

  it('removes record and additions unread when their combined size exceeds 256 MiB', () => {
    // 800k-note repro sizes: each file is under 256 MiB alone, but ~292 MB combined.
    const recordPath = put(join(home, '.orca-history-copies-kept.json'), '')
    const addedPath = put(join(home, '.orca-history-copies-kept.added.jsonl'), '')
    truncateSync(recordPath, 145_600_025)
    truncateSync(addedPath, 146_400_000)
    const read: string[] = []
    fsHook.beforeReadFile = (path) => read.push(path)

    expect(readKeptCopies(home)).toEqual({ differs: {}, oversized: [] })
    expect(read.filter((path) => /kept\.(json|added\.jsonl)$/.test(path))).toEqual([])
    expect(existsSync(recordPath)).toBe(false)
    expect(existsSync(addedPath)).toBe(false)

    truncateSync(put(recordPath, ''), 145_600_025)
    truncateSync(put(addedPath, ''), 146_400_000)
    foldKeptCopies(home)
    expect(read.filter((path) => /kept\.(json|added\.jsonl)$/.test(path))).toEqual([])
    expect(existsSync(recordPath)).toBe(false)
    expect(existsSync(addedPath)).toBe(false)

    addKeptCopies(home, { 'new/a.jsonl': 'key-a' })
    expect(readKeptCopies(home).differs).toEqual({ 'new/a.jsonl': 'key-a' })
  })
})

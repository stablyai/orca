import { existsSync, mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type * as NodeFs from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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

let root: string
let home: string

function put(path: string, content: string): string {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content)
  return path
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-codex-copies-limits-'))
  home = join(root, 'codex-accounts', 'acct-1', 'home')
  mkdirSync(home, { recursive: true })
  writeFileSync(join(home, '.orca-managed-home'), 'acct-1\n')
})

afterEach(() => {
  fsHook.beforeReadFile = undefined
  rmSync(root, { recursive: true, force: true })
})

describe('codex account copies cancellation and notes limits', () => {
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

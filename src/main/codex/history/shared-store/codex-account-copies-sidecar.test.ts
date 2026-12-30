import { execFileSync } from 'node:child_process'
import {
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { listCodexAccountCopies } from './codex-account-copies'
import {
  addKeptCopies,
  readKeptCopies,
  writeKeptCopies,
  writeOversizedCopies
} from './codex-account-copies-kept'
import { runCodexAccountCopiesRequest } from './codex-account-copies-requests'
import { noteHomeWalk, skipQuietHome } from './codex-account-copies-quiet'
import {
  appendSidecarFile,
  readSidecarFile,
  replaceSidecarFile
} from './codex-account-copies-sidecar'

let root: string
let home: string
let store: string

function put(path: string, content: string): string {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content)
  return path
}

describe('codex account copies link safety', () => {
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'orca-codex-copies-sidecar-'))
    home = join(root, 'codex-accounts', 'acct-1', 'home')
    store = join(root, 'codex')
    mkdirSync(home, { recursive: true })
    mkdirSync(store, { recursive: true })
    writeFileSync(join(home, '.orca-managed-home'), 'acct-1\n')
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('refuses symlink aliases at sidecar dotfiles without modifying targets', () => {
    const quietTarget = put(join(root, 'outside-quiet.txt'), 'keep quiet target')
    const addedTarget = put(join(root, 'outside-added.txt'), '["a","k"]\n')
    const keptTarget = put(join(root, 'outside-kept.txt'), '{"version":2,"differs":{"x":"y"}}\n')
    const oversizedTarget = put(join(root, 'outside-oversized.txt'), '["big.jsonl"]\n')

    symlinkSync(quietTarget, join(home, '.orca-history-copies-quiet'))
    symlinkSync(addedTarget, join(home, '.orca-history-copies-kept.added.jsonl'))
    symlinkSync(keptTarget, join(home, '.orca-history-copies-kept.json'))
    symlinkSync(oversizedTarget, join(home, '.orca-history-copies-oversized.json'))

    expect(skipQuietHome(home)).toBe(false)
    expect(readKeptCopies(home)).toEqual({ differs: {}, oversized: [] })

    listCodexAccountCopies({
      accountHome: home,
      storeHome: store,
      managedAccountsRoot: join(root, 'codex-accounts'),
      maxBytes: 4 * 1024 ** 3,
      launchBytes: 4 * 1024 ** 3,
      oversizedTurn: false,
      deadline: Infinity
    })
    noteHomeWalk(home, { complete: true, found: 0 })
    noteHomeWalk(home, { complete: true, found: 1 })
    addKeptCopies(home, { 'new/a.jsonl': 'key-a' })
    writeKeptCopies(home, { differs: { 'new/a.jsonl': 'key-a' }, oversized: [] })
    writeOversizedCopies(home, ['new/big.jsonl'])

    expect(readFileSync(quietTarget, 'utf8')).toBe('keep quiet target')
    expect(readFileSync(addedTarget, 'utf8')).toBe('["a","k"]\n')
    expect(readFileSync(keptTarget, 'utf8')).toBe('{"version":2,"differs":{"x":"y"}}\n')
    expect(readFileSync(oversizedTarget, 'utf8')).toBe('["big.jsonl"]\n')
    expect(lstatSync(join(home, '.orca-history-copies-quiet')).isSymbolicLink()).toBe(true)
    expect(lstatSync(join(home, '.orca-history-copies-kept.added.jsonl')).isSymbolicLink()).toBe(
      true
    )
    expect(lstatSync(join(home, '.orca-history-copies-kept.json')).isSymbolicLink()).toBe(true)
    expect(lstatSync(join(home, '.orca-history-copies-oversized.json')).isSymbolicLink()).toBe(true)
  })

  it('refuses hard-link aliases at sidecar dotfiles without modifying targets', () => {
    const quietTarget = put(join(root, 'hard-quiet.txt'), 'keep hard quiet')
    const addedTarget = put(join(root, 'hard-added.txt'), '["a","k"]\n')
    const keptTarget = put(join(root, 'hard-kept.txt'), '{"version":2,"differs":{"x":"y"}}\n')
    const oversizedTarget = put(join(root, 'hard-oversized.txt'), '["big.jsonl"]\n')

    linkSync(quietTarget, join(home, '.orca-history-copies-quiet'))
    linkSync(addedTarget, join(home, '.orca-history-copies-kept.added.jsonl'))
    linkSync(keptTarget, join(home, '.orca-history-copies-kept.json'))
    linkSync(oversizedTarget, join(home, '.orca-history-copies-oversized.json'))

    expect(skipQuietHome(home)).toBe(false)
    expect(readKeptCopies(home)).toEqual({ differs: {}, oversized: [] })

    listCodexAccountCopies({
      accountHome: home,
      storeHome: store,
      managedAccountsRoot: join(root, 'codex-accounts'),
      maxBytes: 4 * 1024 ** 3,
      launchBytes: 4 * 1024 ** 3,
      oversizedTurn: false,
      deadline: Infinity
    })
    noteHomeWalk(home, { complete: true, found: 0 })
    noteHomeWalk(home, { complete: true, found: 1 })
    addKeptCopies(home, { 'new/a.jsonl': 'key-a' })
    writeKeptCopies(home, { differs: { 'new/a.jsonl': 'key-a' }, oversized: [] })
    writeOversizedCopies(home, ['new/big.jsonl'])

    expect(readFileSync(quietTarget, 'utf8')).toBe('keep hard quiet')
    expect(readFileSync(addedTarget, 'utf8')).toBe('["a","k"]\n')
    expect(readFileSync(keptTarget, 'utf8')).toBe('{"version":2,"differs":{"x":"y"}}\n')
    expect(readFileSync(oversizedTarget, 'utf8')).toBe('["big.jsonl"]\n')
    expect(lstatSync(quietTarget).nlink).toBe(2)
    expect(lstatSync(addedTarget).nlink).toBe(2)
    expect(lstatSync(keptTarget).nlink).toBe(2)
    expect(lstatSync(oversizedTarget).nlink).toBe(2)
  })

  it('never prunes emptied folders through a link out of the home', async () => {
    const outside = join(root, 'outside')
    mkdirSync(join(outside, '2026', '11', '20'), { recursive: true })
    const linked = join(home, 'sessions.orca-profile-merge')
    symlinkSync(outside, linked, process.platform === 'win32' ? 'junction' : 'dir')
    const real = join(home, 'archived_sessions.orca-profile-merge')
    mkdirSync(join(real, '2026', '11', '20'), { recursive: true })

    await runCodexAccountCopiesRequest({
      op: 'prune',
      accountHome: home,
      folders: [
        'sessions.orca-profile-merge/2026/11/20',
        'archived_sessions.orca-profile-merge/2026/11/20'
      ]
    })

    expect(existsSync(join(outside, '2026', '11', '20'))).toBe(true)
    expect(existsSync(real)).toBe(false)
  })

  it('uses random exclusive temp staging and leaves pre-existing temp files untouched', () => {
    const recordPath = join(home, '.orca-history-copies-kept.json')
    const victim = put(join(root, 'temp-victim.txt'), 'do not overwrite')
    const predictableTmp = `${recordPath}.${process.pid}.tmp`
    symlinkSync(victim, predictableTmp)

    writeKeptCopies(home, { differs: { 'new/a.jsonl': 'key-a' }, oversized: [] })

    expect(readFileSync(victim, 'utf8')).toBe('do not overwrite')
    expect(lstatSync(predictableTmp).isSymbolicLink()).toBe(true)
    expect(readKeptCopies(home).differs).toEqual({ 'new/a.jsonl': 'key-a' })

    const collidingTmp = put(join(home, '.orca-history-copies-kept.json.colliding.tmp'), 'existing')
    expect(replaceSidecarFile(recordPath, '{"version":2,"differs":{}}\n', collidingTmp)).toBe(false)
    expect(readFileSync(collidingTmp, 'utf8')).toBe('existing')
    expect(readKeptCopies(home).differs).toEqual({ 'new/a.jsonl': 'key-a' })
  })

  it('enforces maxBytes on read and does not block on a FIFO sidecar', () => {
    const exact = put(join(home, '.orca-history-copies-kept.json'), '1234')
    expect(readSidecarFile(exact, 4)).toBe('1234')
    expect(readSidecarFile(exact, 3)).toBeNull()

    if (process.platform !== 'win32') {
      const fifo = join(home, '.orca-history-copies-kept.added.jsonl')
      execFileSync('mkfifo', [fifo])
      expect(readSidecarFile(fifo, 1024)).toBeNull()
      expect(appendSidecarFile(fifo, 'line\n')).toBe(false)
      expect(lstatSync(fifo).isFIFO()).toBe(true)
    }
  })
})

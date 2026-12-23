import {
  appendFileSync,
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  truncateSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import type * as NodeFs from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanUpCodexAccountCopies } from './codex-account-copies-cleanup'
import { runCodexAccountCopiesRequest } from './codex-account-copies-requests'
import { listCodexAccountCopies } from './codex-account-copies'
import { compareTrashedCopies } from './codex-account-copies-delete'
import { originalHoldsCopy } from './codex-account-copy-content'
import { stopCopiesWorker, type CodexAccountCopiesWorker } from './codex-account-copies-worker'
import {
  addKeptCopies,
  foldKeptCopies,
  readKeptCopies,
  writeKeptCopies,
  writeOversizedCopies
} from './codex-account-copies-kept'
import type { CodexAccountCopiesRequest } from './codex-account-copies-worker-protocol'
import type { CodexHistoryMoveOutcome } from '../../../telemetry/codex-history-move-telemetry'

// Runs before each lstat (or read), to change the disk at an exact moment.
const lstatHook = vi.hoisted(() => {
  const hook: {
    before?: (path: string) => void
    beforeRead?: () => void
    beforeReadFile?: (path: string) => void
  } = {}
  return hook
})
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>()
  function lstatSync(...args: Parameters<typeof actual.lstatSync>) {
    lstatHook.before?.(String(args[0]))
    return actual.lstatSync(...args)
  }
  function readSync(...args: Parameters<typeof actual.readSync>) {
    lstatHook.beforeRead?.()
    return actual.readSync(...args)
  }
  function readFileSync(...args: Parameters<typeof actual.readFileSync>) {
    lstatHook.beforeReadFile?.(String(args[0]))
    return actual.readFileSync(...args)
  }
  const fs = { ...actual, lstatSync, readSync, readFileSync }
  return { ...fs, default: fs }
})

const REL = '2026/11/20/rollout-2026-11-20T10-00-00-0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b.jsonl'
const LINE_1 = '{"type":"session_meta"}\n'
const LINE_2 = '{"type":"response_item","text":"second turn"}\n'

let root: string
let home: string
let store: string

function put(path: string, content: string | Buffer): string {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content)
  return path
}

const conflictCopy = (rel = REL): string => join(home, 'sessions.orca-profile-merge', rel)
const storeFile = (rel = REL): string => join(store, 'sessions', rel)
const otherThread = (n: number): string => REL.replace('0199a1b2', `0199a1b${n}`)
const trashDir = (): string => join(home, '.orca-copies-trash.orca-profile-merge')
const inTrash = (copy: string): string =>
  join(trashDir(), copy.slice(home.length + 1).replaceAll('\\', '/'))

function run(
  options: {
    outcome?: CodexHistoryMoveOutcome
    /** The open check: before the move (`move`) and before the delete (`delete`). */
    open?: (paths: string[], when: 'move' | 'delete') => Set<string> | null
    acl?: (paths: string[]) => Set<string> | null
    /** False: Codex's lock coordination can't be taken. */
    locks?: boolean
    /** The home's volume verdict (null: can't tell). */
    volume?: 'ok' | 'network' | 'volume-type' | null
    /** Runs just before the worker gets this request. */
    before?: Partial<
      Record<CodexAccountCopiesRequest['op'], (request: CodexAccountCopiesRequest) => void>
    >
    /** This worker step never answers, as on a hung mount. */
    hang?: CodexAccountCopiesRequest['op']
    /** This worker step answers with a failure, as a stop's answer does. */
    fail?: CodexAccountCopiesRequest['op']
    events?: string[]
    homes?: string[]
    random?: () => number
  } = {}
) {
  let moved = false
  const volume = async (path: string) =>
    path === home && options.volume !== undefined ? options.volume : ('ok' as const)
  const holdLocks = async () => {
    if (options.locks === false) {
      return null
    }
    options.events?.push('hold')
    return {
      stillHeld: () => true,
      release: async () => {
        options.events?.push('release')
      }
    }
  }
  return cleanUpCodexAccountCopies({
    homes: options.homes ?? [home],
    storeHome: store,
    platform: 'darwin',
    managedAccountsRoot: join(root, 'codex-accounts'),
    moveOutcome: () => options.outcome ?? 'moved',
    shouldStop: () => false,
    findOpen: async (paths) => {
      options.events?.push('open')
      return options.open ? options.open(paths, moved ? 'delete' : 'move') : new Set()
    },
    findAcl: async (paths) => (options.acl ? options.acl([...paths]) : new Set()),
    onHold: (holding) => options.events?.push(holding ? 'hold-on' : 'hold-off'),
    random: options.random ?? (() => 0.5),
    lockHoldMs: 50,
    lockSlackMs: 20,
    pause: async () => {},
    worker: {
      call: async (request) => {
        options.events?.push(request.op)
        moved = request.op === 'trash' || (moved && request.op !== 'finish')
        options.before?.[request.op]?.(request)
        if (options.hang === request.op) {
          return new Promise<never>(() => {})
        }
        if (options.fail === request.op) {
          return { ok: false as const, message: 'Codex account copies cleanup stopped' }
        }
        return runCodexAccountCopiesRequest(request, holdLocks, volume).catch((error: unknown) => ({
          ok: false as const,
          message: String(error)
        }))
      },
      stop: async () => {
        options.events?.push('stop')
      }
    }
  })
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-codex-copies-'))
  home = join(root, 'codex-accounts', 'acct-1', 'home')
  store = join(root, 'codex')
  mkdirSync(home, { recursive: true })
  writeFileSync(join(home, '.orca-managed-home'), 'acct-1\n')
})

afterEach(() => {
  lstatHook.before = undefined
  lstatHook.beforeRead = undefined
  lstatHook.beforeReadFile = undefined
  rmSync(root, { recursive: true, force: true })
})

describe('cleanUpCodexAccountCopies', () => {
  it('deletes a copy identical to or a prefix of its original, keeps one with bytes it lacks', async () => {
    put(storeFile(), LINE_1 + LINE_2)
    const prefix = put(conflictCopy(), LINE_1)
    put(storeFile(otherThread(3)), LINE_1 + LINE_2)
    const identical = put(conflictCopy(otherThread(3)), LINE_1 + LINE_2)
    // Same size, one byte different: only reading both shows it.
    put(storeFile(otherThread(4)), LINE_1 + LINE_2)
    const differs = put(conflictCopy(otherThread(4)), LINE_1 + LINE_2.replace('second', 'secAnd'))
    // The copy has a turn ~/.codex never got.
    put(storeFile(otherThread(5)), LINE_1)
    const longer = put(conflictCopy(otherThread(5)), LINE_1 + LINE_2)
    const orphan = put(conflictCopy(otherThread(6)), LINE_1)

    const tally = await run()

    expect(existsSync(prefix)).toBe(false)
    expect(existsSync(identical)).toBe(false)
    expect(readFileSync(differs, 'utf8')).toBe(LINE_1 + LINE_2.replace('second', 'secAnd'))
    expect(existsSync(longer)).toBe(true)
    expect(existsSync(orphan)).toBe(true)
    expect(tally).toMatchObject({ deleted: 2, differs: 2, restored: 1, missing_original: 1 })
    expect(existsSync(trashDir())).toBe(false)
    expect(readFileSync(storeFile(), 'utf8')).toBe(LINE_1 + LINE_2)
  })

  it('does not move a copy again that differed, until either file changes', async () => {
    put(storeFile(), LINE_1 + LINE_2)
    const copy = put(conflictCopy(), LINE_1.replace('meta', 'mETA'))
    await run()
    const events: string[] = []

    await run({ events })
    expect(events).not.toContain('trash')
    appendFileSync(storeFile(), LINE_2)
    // That walk found nothing to delete: the home is quiet for a day.
    rmSync(join(home, '.orca-history-copies-quiet'))
    await run({ events })

    expect(events).toContain('trash')
    expect(existsSync(copy)).toBe(true)
  })

  it('keeps a copy whose thread a Codex has open to append, before it writes anything', async () => {
    put(storeFile(), LINE_1)
    const copy = put(conflictCopy(), LINE_1)
    // With coordination held, a lock file still there belongs to a live Codex.
    put(join(store, 'thread-writer-locks', '0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b.lock'), '')

    expect(await run()).toMatchObject({ deleted: 0, busy: 1 })
    expect(existsSync(copy)).toBe(true)
  })

  it('keeps every copy when Codex lock coordination cannot be held', async () => {
    put(storeFile(), LINE_1)
    const copy = put(conflictCopy(), LINE_1)

    await run({ locks: false })

    expect(existsSync(copy)).toBe(true)
  })

  it('puts a copy back when its original was truncated after the rename', async () => {
    put(storeFile(), LINE_1 + LINE_2)
    const copy = put(conflictCopy(), LINE_1 + LINE_2)

    await run({ before: { compare: () => writeFileSync(storeFile(), LINE_1.slice(0, 4)) } })

    expect(readFileSync(copy, 'utf8')).toBe(LINE_1 + LINE_2)
  })

  it('puts a copy back when either file changed between the compare and the delete', async () => {
    put(storeFile(), LINE_1 + LINE_2)
    const copy = put(conflictCopy(), LINE_1)
    put(storeFile(otherThread(3)), LINE_1 + LINE_2)
    const second = put(conflictCopy(otherThread(3)), LINE_1)

    await run({
      before: {
        finish: () => {
          appendFileSync(inTrash(copy), 'late')
          writeFileSync(storeFile(otherThread(3)), 'x')
        }
      }
    })

    expect(readFileSync(copy, 'utf8')).toBe(`${LINE_1}late`)
    expect(readFileSync(second, 'utf8')).toBe(LINE_1)
  })

  it('keeps a plain copy against a cut-off compressed original, and never decodes one', async () => {
    const whole = zstdCompressSync(Buffer.from(LINE_1 + LINE_2))
    // The checksum cut off: every declared byte still decodes.
    put(`${storeFile()}.zst`, whole.subarray(0, -4))
    const readable = put(conflictCopy(), LINE_1)
    put(`${storeFile(otherThread(3))}.zst`, whole)
    const twin = put(conflictCopy(otherThread(3)), LINE_1)
    // A `.zst` copy that is a prefix of its original is a damaged file.
    put(`${storeFile(otherThread(4))}.zst`, whole)
    const cut = put(`${conflictCopy(otherThread(4))}.zst`, whole.subarray(0, -4))
    // Identical compressed bytes are the one `.zst` case that goes.
    put(`${storeFile(otherThread(5))}.zst`, whole)
    const sameZst = put(`${conflictCopy(otherThread(5))}.zst`, whole)

    const tally = await run()

    expect(existsSync(readable)).toBe(true)
    expect(existsSync(twin)).toBe(true)
    expect(existsSync(cut)).toBe(true)
    expect(existsSync(sameZst)).toBe(false)
    expect(tally).toMatchObject({ compressed: 2, differs: 1, deleted: 1 })
  })

  it.skipIf(process.platform === 'win32')(
    'keeps a copy another user could write, which no open check can see them hold',
    async () => {
      put(storeFile(), LINE_1)
      const copy = put(conflictCopy(), LINE_1)
      chmodSync(copy, 0o666)

      await run()

      expect(existsSync(copy)).toBe(true)
    }
  )

  it('puts a copy back when it has an ACL entry, or ACLs cannot be read', async () => {
    put(storeFile(), LINE_1)
    const copy = put(conflictCopy(), LINE_1)

    await run({ acl: (paths) => new Set(paths) })
    expect(readFileSync(copy, 'utf8')).toBe(LINE_1)
    await run({ acl: () => null })
    expect(readFileSync(copy, 'utf8')).toBe(LINE_1)
  })

  it('keeps a copy a process has open, before the move or before the delete, or when that cannot be told', async () => {
    put(storeFile(), LINE_1)
    const copy = put(conflictCopy(), LINE_1)

    for (const when of ['move', 'delete'] as const) {
      await run({ open: (paths, at) => (at === when ? new Set(paths) : new Set()) })
      expect(readFileSync(copy, 'utf8')).toBe(LINE_1)
      await run({ open: (_, at) => (at === when ? null : new Set()) })
      expect(readFileSync(copy, 'utf8')).toBe(LINE_1)
    }
    expect(existsSync(trashDir())).toBe(false)
  })

  it('lets go of the locks on time when a rename is stuck, and the next launch puts it back', async () => {
    put(storeFile(), LINE_1 + LINE_2)
    const copy = put(conflictCopy(), LINE_1.replace('meta', 'mETA'))
    const events: string[] = []

    expect(
      await run({
        events,
        // The rename lands, but its answer never arrives.
        before: {
          trash: () => {
            mkdirSync(dirname(inTrash(copy)), { recursive: true })
            renameSync(copy, inTrash(copy))
          }
        },
        hang: 'trash'
      })
    ).toBeNull()
    expect(events).toContain('stop')

    await run()
    expect(readFileSync(copy, 'utf8')).toBe(LINE_1.replace('meta', 'mETA'))
  })

  it.skipIf(process.platform === 'win32')(
    'kills the lock helper when a move holding the lock never answers, or is answered by a stop',
    async () => {
      for (const way of ['hang', 'fail'] as const) {
        put(storeFile(), LINE_1)
        put(conflictCopy(), LINE_1)
        const helper = spawn('sleep', ['60'])
        const exited = new Promise((resolve) => helper.once('exit', resolve))

        await run({
          before: {
            trash: (request) => {
              if (request.op === 'trash' && helper.pid) {
                Atomics.store(request.helperPid, 0, helper.pid)
              }
            }
          },
          [way]: 'trash'
        })

        await exited
        expect(helper.signalCode).toBe('SIGTERM')
      }
    }
  )

  it.skipIf(process.platform === 'win32')(
    'kills the volume probes when the worker is stopped while they run',
    async () => {
      const probe = spawn('sleep', ['60'])
      const exited = new Promise((resolve) => probe.once('exit', resolve))

      await run({
        before: {
          volume: (request) => {
            if (request.op === 'volume' && probe.pid) {
              Atomics.store(request.probes, 1, probe.pid)
            }
          }
        },
        fail: 'volume'
      })

      await exited
      expect(probe.signalCode).toBe('SIGTERM')
    }
  )

  it('remembers a differing copy even when the run stops before its home is done', async () => {
    put(storeFile(), LINE_1 + LINE_2)
    put(conflictCopy(), LINE_1.replace('meta', 'mETA'))
    await run({ fail: 'prune' })
    const events: string[] = []

    await run({ events })

    expect(events).not.toContain('trash')
  })

  it('notes differing copies without rewriting the record until the notes are as large as it', () => {
    const many = Object.fromEntries(
      Array.from({ length: 1000 }, (_, n) => [`old/${n}.jsonl`, `key-${n}`])
    )
    writeKeptCopies(home, { differs: many, oversized: [] })
    const record = join(home, '.orca-history-copies-kept.json')
    const added = join(home, '.orca-history-copies-kept.added.jsonl')
    const before = lstatSync(record)
    // An append torn by a crash: the next one still keeps its first note.
    writeFileSync(added, '["torn","ke')

    addKeptCopies(home, { 'new/a.jsonl': 'key-a' })
    addKeptCopies(home, { 'new/b.jsonl': 'key-b' })
    foldKeptCopies(home)

    expect(lstatSync(record).ino).toBe(before.ino)
    expect(lstatSync(added).size).toBe(
      '["torn","ke\n["new/a.jsonl","key-a"]\n\n["new/b.jsonl","key-b"]\n'.length
    )
    expect(Object.keys(readKeptCopies(home).differs)).toHaveLength(1002)

    addKeptCopies(home, Object.fromEntries(Object.entries(many).map(([k, v]) => [`more/${k}`, v])))
    foldKeptCopies(home)

    expect(existsSync(added)).toBe(false)
    expect(Object.keys(readKeptCopies(home).differs)).toHaveLength(2002)
  })

  it('charges a failed compare its whole batch, so later homes get only what is left', async () => {
    put(storeFile(), LINE_1)
    put(conflictCopy(), LINE_1)
    const second = join(root, 'codex-accounts', 'acct-2', 'home')
    put(join(second, '.orca-managed-home'), 'acct-2\n')
    const budgets: number[] = []

    await run({
      homes: [home, second],
      random: () => 0,
      fail: 'compare',
      before: {
        list: (request) => {
          if (request.op === 'list') {
            budgets.push(request.maxBytes)
          }
        }
      }
    })

    expect(budgets).toEqual([4 * 1024 ** 3, 4 * 1024 ** 3 - 2 * LINE_1.length])
  })

  it('removes a notes file too large to be real, unread, so later notes are kept', () => {
    truncateSync(put(join(home, '.orca-history-copies-kept.json'), ''), 300 * 1024 ** 2)
    truncateSync(put(join(home, '.orca-history-copies-kept.added.jsonl'), ''), 300 * 1024 ** 2)
    const read: string[] = []
    lstatHook.beforeReadFile = (path) => read.push(path)

    expect(readKeptCopies(home)).toEqual({ differs: {}, oversized: [] })
    expect(read.filter((path) => /kept\.(json|added\.jsonl)$/.test(path))).toEqual([])
    addKeptCopies(home, { 'new/a.jsonl': 'key-a' })
    expect(readKeptCopies(home).differs).toEqual({ 'new/a.jsonl': 'key-a' })
  })

  it('puts back a copy whose original changed while they were compared', () => {
    const copy = put(join(trashDir(), 'sessions.orca-profile-merge', REL), LINE_1)
    put(storeFile(), LINE_1)
    lstatHook.beforeRead = () => {
      lstatHook.beforeRead = undefined
      appendFileSync(storeFile(), LINE_2)
    }

    const { passed, tally } = compareTrashedCopies(
      home,
      store,
      [
        {
          trashed: copy,
          from: `sessions.orca-profile-merge/${REL}`,
          original: storeFile(),
          size: LINE_1.length
        }
      ],
      Infinity
    )

    expect(passed).toEqual([])
    expect(tally.changed).toBe(1)
    expect(readFileSync(conflictCopy(), 'utf8')).toBe(LINE_1)
  })

  it('puts back a copy written to since it was listed, unread', () => {
    const copy = put(join(trashDir(), 'sessions.orca-profile-merge', REL), LINE_1 + LINE_2)
    put(storeFile(), LINE_1 + LINE_2)
    const read = { bytes: 0 }
    lstatHook.beforeRead = () => {
      read.bytes += 1
    }

    const { passed, tally } = compareTrashedCopies(
      home,
      store,
      [
        {
          trashed: copy,
          from: `sessions.orca-profile-merge/${REL}`,
          original: storeFile(),
          size: LINE_1.length
        }
      ],
      Infinity
    )

    expect(passed).toEqual([])
    expect(tally.changed).toBe(1)
    expect(read.bytes).toBe(0)
    expect(readFileSync(conflictCopy(), 'utf8')).toBe(LINE_1 + LINE_2)
  })

  it('keeps a copy whose original sits behind a folder link, even on the same volume', () => {
    const elsewhere = join(root, 'elsewhere')
    put(join(elsewhere, basename(REL)), LINE_1)
    mkdirSync(dirname(dirname(storeFile())), { recursive: true })
    symlinkSync(elsewhere, dirname(storeFile()))
    put(conflictCopy(), LINE_1)

    const { candidates, tally } = listCodexAccountCopies({
      accountHome: home,
      storeHome: store,
      managedAccountsRoot: join(root, 'codex-accounts'),
      maxBytes: 4 * 1024 ** 3,
      launchBytes: 4 * 1024 ** 3,
      oversizedTurn: false,
      deadline: Infinity
    })

    expect(candidates).toEqual([])
    expect(tally.stuckVolumeType).toBe(1)
  })

  it.skipIf(process.platform === 'win32')(
    'forgets a gone oversized copy, even on a cut-short walk, without rewriting other notes',
    () => {
      put(storeFile(), LINE_1)
      put(conflictCopy(), LINE_1)
      // A folder that can't be listed leaves the walk partial, so its old notes are kept.
      const locked = join(home, 'sessions.orca-profile-merge', '2025')
      mkdirSync(locked, { recursive: true })
      chmodSync(locked, 0o000)
      writeKeptCopies(home, { differs: { 'old/a.jsonl': 'key-a' }, oversized: [] })
      writeOversizedCopies(home, [`sessions.orca-profile-merge/${otherThread(7)}`])
      const notes = lstatSync(join(home, '.orca-history-copies-kept.json')).ino

      try {
        listCodexAccountCopies({
          accountHome: home,
          storeHome: store,
          managedAccountsRoot: join(root, 'codex-accounts'),
          maxBytes: 4 * 1024 ** 3,
          launchBytes: 4 * 1024 ** 3,
          oversizedTurn: true,
          deadline: Infinity
        })
      } finally {
        chmodSync(locked, 0o755)
      }

      expect(readKeptCopies(home).oversized).toEqual([])
      expect(lstatSync(join(home, '.orca-history-copies-kept.json')).ino).toBe(notes)
    }
  )

  it('skips a home for a day after a whole walk found nothing to delete', async () => {
    put(storeFile(otherThread(9)), LINE_1)
    put(conflictCopy(), LINE_1)
    const walked: number[] = []

    walked.push((await run())?.missing_original ?? -1)
    walked.push((await run())?.missing_original ?? -1)
    // Long past a day old.
    utimesSync(join(home, '.orca-history-copies-quiet'), new Date(0), new Date(0))
    walked.push((await run())?.missing_original ?? -1)

    expect(walked).toEqual([1, 0, 1])
  })

  it('reads no notes for a quiet home', () => {
    writeKeptCopies(home, { differs: { 'old/a.jsonl': 'key-a' }, oversized: [] })
    writeFileSync(join(home, '.orca-history-copies-quiet'), '')
    const read: string[] = []
    lstatHook.beforeReadFile = (path) => read.push(path)

    listCodexAccountCopies({
      accountHome: home,
      storeHome: store,
      managedAccountsRoot: join(root, 'codex-accounts'),
      maxBytes: 4 * 1024 ** 3,
      launchBytes: 4 * 1024 ** 3,
      oversizedTurn: true,
      deadline: Infinity
    })

    expect(read.filter((path) => path.includes('.orca-history-copies'))).toEqual([])
  })

  it('keeps a copy on macOS when its original is open at the delete', async () => {
    put(storeFile(), LINE_1)
    const copy = put(conflictCopy(), LINE_1)

    await run({
      open: (paths, at) =>
        new Set(at === 'delete' ? paths.filter((path) => path === storeFile()) : [])
    })

    expect(readFileSync(copy, 'utf8')).toBe(LINE_1)
  })

  it('offers the oversized turn to the next home when the first remembers no such pair', async () => {
    const second = join(root, 'codex-accounts', 'acct-2', 'home')
    put(join(second, '.orca-managed-home'), 'acct-2\n')
    const turns: boolean[] = []

    await run({
      homes: [home, second],
      random: () => 0,
      before: {
        list: (request) => {
          if (request.op === 'list') {
            turns.push(request.oversizedTurn)
          }
        }
      }
    })

    expect(turns).toEqual([true, true])
  })

  it('stops without waiting on a worker thread that never exits, unless a move holds the lock', async () => {
    const worker: CodexAccountCopiesWorker = {
      call: async () => ({ ok: false, message: 'not called' }),
      stop: () => new Promise<void>(() => {})
    }
    let stopped = false
    void stopCopiesWorker(worker, null, 60_000).then(() => {
      stopped = true
    })
    await new Promise((resolve) => setImmediate(resolve))
    expect(stopped).toBe(true)

    let finishMove = (): void => {}
    const move = new Promise<void>((resolve) => {
      finishMove = resolve
    })
    stopped = false
    void stopCopiesWorker(worker, move, 60_000).then(() => {
      stopped = true
    })
    await new Promise((resolve) => setImmediate(resolve))
    expect(stopped).toBe(false)
    finishMove()
    await move
    await new Promise((resolve) => setImmediate(resolve))
    expect(stopped).toBe(true)
  })

  it('marks the lock held only around the move, never during the checks before it', async () => {
    put(storeFile(), LINE_1)
    put(conflictCopy(), LINE_1)
    const events: string[] = []

    await run({ events })

    expect(events.slice(events.indexOf('hold-on') - 1, events.indexOf('hold-off') + 1)).toEqual([
      'open',
      'hold-on',
      'trash',
      'hold',
      'release',
      'hold-off'
    ])
  })

  it.skipIf(process.platform === 'win32')(
    'never reads a pair larger than the oversized ceiling, on any turn',
    () => {
      const huge = 9 * 1024 ** 3
      truncateSync(put(storeFile(), ''), huge)
      const copy = put(conflictCopy(), '')
      truncateSync(copy, huge)
      const list = (oversizedTurn: boolean) =>
        listCodexAccountCopies({
          accountHome: home,
          storeHome: store,
          managedAccountsRoot: join(root, 'codex-accounts'),
          maxBytes: 4 * 1024 ** 3,
          launchBytes: 4 * 1024 ** 3,
          oversizedTurn,
          deadline: Infinity
        })

      expect(list(false).candidates).toEqual([])
      expect(list(true).candidates).toEqual([])
      expect(existsSync(copy)).toBe(true)
    }
  )

  it('prunes only the folders it moved copies out of', async () => {
    put(storeFile(), LINE_1)
    const copy = put(conflictCopy(), LINE_1)
    const untouched = join(home, 'sessions.orca-profile-merge', '2025', '01', '01')
    mkdirSync(untouched, { recursive: true })

    await run()

    expect(existsSync(copy)).toBe(false)
    expect(existsSync(dirname(copy))).toBe(false)
    expect(existsSync(untouched)).toBe(true)
  })

  it('keeps a leftover whose old place is taken beside it, once, never over the newer file', async () => {
    put(storeFile(), LINE_1 + LINE_2)
    const newer = put(conflictCopy(), LINE_1 + LINE_2 + LINE_2)
    put(inTrash(newer), LINE_1)

    await run()

    const beside = readdirSync(dirname(newer)).filter((name) => name.includes('.orca-leftover-'))
    expect(beside).toHaveLength(1)
    expect(readFileSync(join(dirname(newer), beside[0]), 'utf8')).toBe(LINE_1)
    expect(readFileSync(newer, 'utf8')).toBe(LINE_1 + LINE_2 + LINE_2)
    expect(existsSync(trashDir())).toBe(false)
  })

  it.skipIf(process.platform === 'win32')(
    'keeps a copy whose original sits behind a link out of ~/.codex',
    async () => {
      const elsewhere = join(root, 'other-volume', '20')
      put(join(elsewhere, basename(REL)), LINE_1 + LINE_2)
      mkdirSync(dirname(dirname(storeFile())), { recursive: true })
      symlinkSync(elsewhere, dirname(storeFile()))
      const copy = put(conflictCopy(), LINE_1)

      expect(await run()).toMatchObject({ stuckVolumeType: 1, deleted: 0 })
      expect(readFileSync(copy, 'utf8')).toBe(LINE_1)
    }
  )

  it('keeps every copy on a network or coarse-timestamp volume, or one that cannot be told', async () => {
    put(storeFile(), LINE_1)
    const copy = put(conflictCopy(), LINE_1)

    const events: string[] = []
    // Asked of the worker, so no probe (PowerShell on Windows) ever starts on main.
    expect(await run({ volume: 'network', events })).toMatchObject({
      stuckNetworkVolume: 1,
      deleted: 0
    })
    expect(events).toContain('volume')
    expect(await run({ volume: null })).toMatchObject({ stuckNetworkVolume: 1, deleted: 0 })
    expect(await run({ volume: 'volume-type' })).toMatchObject({ stuckVolumeType: 1, deleted: 0 })
    expect(existsSync(copy)).toBe(true)
  })

  it('keeps every copy of a home whose move is stuck', async () => {
    put(storeFile(), LINE_1)
    const copy = put(conflictCopy(), LINE_1)

    for (const outcome of ['busy', 'refused', 'incomplete', 'failed'] as const) {
      await run({ outcome })
    }
    expect(existsSync(copy)).toBe(true)
  })

  it('touches nothing in a folder that is not an Orca account home', async () => {
    rmSync(join(home, '.orca-managed-home'))
    put(storeFile(), LINE_1)
    const copy = put(conflictCopy(), LINE_1)

    await run()

    expect(existsSync(copy)).toBe(true)
  })

  it('never follows a link out of the home', async () => {
    put(storeFile(), LINE_1)
    const elsewhere = join(root, 'backup')
    const backupCopy = put(join(elsewhere, REL), LINE_1)
    symlinkSync(elsewhere, join(home, 'sessions.orca-profile-merge'), 'junction')

    await run()

    expect(existsSync(backupCopy)).toBe(true)
  })

  it.skipIf(process.platform === 'win32')(
    'keeps a copy whose folder became a link after the walk',
    async () => {
      put(storeFile(), LINE_1)
      const copy = put(conflictCopy(), LINE_1)
      const folder = dirname(copy)
      const moved = join(root, 'moved')

      await run({
        before: {
          trash: () => {
            renameSync(folder, moved)
            symlinkSync(moved, folder)
          }
        }
      })

      expect(existsSync(join(moved, basename(copy)))).toBe(true)
    }
  )
})

describe('compareTrashedCopies', () => {
  it.skipIf(process.platform === 'win32')(
    'checks each original afresh, so a folder repointed mid-batch keeps the later copy',
    () => {
      const relB = otherThread(3)
      put(storeFile(), LINE_1)
      put(storeFile(relB), LINE_1)
      const trashA = put(inTrash(conflictCopy()), LINE_1)
      const trashB = put(inTrash(conflictCopy(relB)), LINE_1)
      const folder = dirname(storeFile())
      // The same bytes on another volume, as far as ~/.codex's checks know.
      const elsewhere = join(root, 'other-volume')
      put(join(elsewhere, basename(relB)), LINE_1)
      let swapped = false
      lstatHook.before = (path) => {
        if (path === trashB && !swapped) {
          swapped = true
          renameSync(folder, `${folder}.real`)
          symlinkSync(elsewhere, folder)
        }
      }
      const copy = (trashed: string, rel: string) => ({
        trashed,
        from: `sessions.orca-profile-merge/${rel}`,
        original: storeFile(rel),
        size: LINE_1.length
      })

      const { passed } = compareTrashedCopies(
        home,
        store,
        [copy(trashA, REL), copy(trashB, relB)],
        Infinity
      )

      expect(passed.map((item) => item.trashed)).toEqual([trashA])
      expect(readFileSync(conflictCopy(relB), 'utf8')).toBe(LINE_1)
    }
  )
})

describe('originalHoldsCopy', () => {
  it('reads the files lstat saw, not one swapped in at the same path', () => {
    const copy = put(join(root, 'copy.jsonl'), LINE_1)
    const original = put(join(root, 'original.jsonl'), LINE_1 + LINE_2)
    const copyStats = lstatSync(copy, { bigint: true })
    const originalStats = lstatSync(original, { bigint: true })
    expect(originalHoldsCopy(copy, copyStats, original, originalStats)).toBe('holds')

    // Another file holding the copy's bytes, put where the original was after its lstat.
    renameSync(original, join(root, 'real.jsonl'))
    put(join(root, 'swap.jsonl'), LINE_1 + LINE_2)
    renameSync(join(root, 'swap.jsonl'), original)

    expect(originalHoldsCopy(copy, copyStats, original, originalStats)).toBe('changed')
  })

  it('never takes a compressed copy for a prefix of a longer compressed original', () => {
    const copy = put(join(root, 'copy.jsonl.zst'), 'abc')
    const original = put(join(root, 'original.jsonl.zst'), 'abcdef')

    expect(
      originalHoldsCopy(
        copy,
        lstatSync(copy, { bigint: true }),
        original,
        lstatSync(original, { bigint: true })
      )
    ).toBe('differs')
  })

  it('counts only the bytes it read, so a pair that differs early spends little budget', () => {
    const size = 4 * 1024 * 1024
    const copy = put(join(root, 'copy.jsonl'), Buffer.alloc(size, 1))
    const original = put(join(root, 'original.jsonl'), Buffer.alloc(size, 2))
    const read = { bytes: 0 }

    expect(
      originalHoldsCopy(
        copy,
        lstatSync(copy, { bigint: true }),
        original,
        lstatSync(original, { bigint: true }),
        read
      )
    ).toBe('differs')
    expect(read.bytes).toBe(2 * 1024 * 1024)
  })

  it('charges the bytes it read even when a later read fails', () => {
    const copy = put(join(root, 'copy.jsonl'), Buffer.alloc(1024 * 1024, 1))
    const original = put(join(root, 'original.jsonl'), Buffer.alloc(1024 * 1024, 1))
    let reads = 0
    lstatHook.beforeRead = () => {
      reads += 1
      if (reads === 2) {
        throw Object.assign(new Error('EIO'), { code: 'EIO' })
      }
    }
    const read = { bytes: 0 }

    expect(() =>
      originalHoldsCopy(
        copy,
        lstatSync(copy, { bigint: true }),
        original,
        lstatSync(original, { bigint: true }),
        read
      )
    ).toThrow('EIO')
    expect(read.bytes).toBe(1024 * 1024)
  })
})

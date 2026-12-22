import { createInterface } from 'node:readline'
import { spawnProcess } from '@orca/process-host'

import {
  chmod,
  link,
  symlink,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  utimes,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { zstdCompressSync } from 'node:zlib'
import { WRITER_LOCKS } from '../shared-store/codex-thread-writer-locks'
import { moveCodexThreadIntoAccountHome } from './codex-thread-account-move'

const thread = '01a1873b-dd61-7641-926c-60dddd810887'
const plain = `rollout-2026-10-29T16-06-51-${thread}.jsonl`
const rewind = `rollout-2026-10-29T16-07-51-${thread}_01a1873b-dd61-7641-926c-60dddd810888.jsonl`
const compressed = `${plain}.zst`

describe('moving a Codex thread into another account home', () => {
  let root: string
  let from: string
  let to: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'codex-account-move-'))
    // The move also searches the default homes, which must not be this machine's.
    vi.stubEnv('HOME', join(root, 'home'))
    vi.stubEnv('USERPROFILE', join(root, 'home'))
    vi.stubEnv('CODEX_HOME', '')
    vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'user-data'))
    ;[from, to] = [join(root, 'from'), join(root, 'to')]
    await mkdir(join(to, WRITER_LOCKS), { recursive: true })
  })

  afterEach(async () => {
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  })

  const at = (home: string, name = compressed) => join(home, 'sessions', '2026', '10', '29', name)

  // Codex keeps a rollout's mtime when it compresses it.
  async function rollout(
    home: string,
    contents: string | Buffer,
    name = compressed,
    modified = 1_000
  ) {
    await mkdir(dirname(at(home, name)), { recursive: true })
    await writeFile(at(home, name), contents)
    await utimes(at(home, name), modified, modified)
  }

  const move = () =>
    moveCodexThreadIntoAccountHome({ threadId: thread, fromHome: from, toHome: to })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'only refuses an unreadable later day when the account needs a missing file',
    async () => {
      await rollout(from, 'original\n', plain)
      await rollout(to, 'original\n', plain)
      const later = join(to, 'sessions', '2026', '10', '30')
      await mkdir(later, { mode: 0o000 })
      try {
        await move()
        expect(await readFile(at(to, plain), 'utf8')).toBe('original\n')
        await rollout(from, 'rewound\n', rewind)
        await expect(move()).rejects.toMatchObject({ code: 'EACCES' })
        await expect(readFile(at(to, rewind))).rejects.toThrow('ENOENT')
      } finally {
        await chmod(later, 0o700)
      }
    }
  )

  it('refuses a partial move and installs the missing rewind on retry', async () => {
    await rollout(from, 'original\n', plain)
    await rollout(from, 'rewound\n', rewind)
    await mkdir(at(to, rewind), { recursive: true })
    await expect(move()).rejects.toThrow()
    expect(await readFile(at(to, plain), 'utf8')).toBe('original\n')
    await rm(at(to, rewind), { recursive: true })
    await move()
    expect(await readFile(at(to, rewind), 'utf8')).toBe('rewound\n')
  })

  it.each(['identical', 'diverged'])(
    'installs a missing rewind after a copy is found to be %s',
    async (kind) => {
      const kept = kind === 'identical' ? 'original\n' : 'local\n'
      await rollout(to, kept, plain)
      await rollout(from, 'original\n', plain)
      await rollout(from, 'rewound\n', rewind)
      if (kind === 'diverged') {
        await moveCodexThreadIntoAccountHome({
          threadId: thread,
          fromHome: from,
          toHome: to,
          mode: 'return'
        })
        await expect(readFile(at(to, rewind))).rejects.toThrow('ENOENT')
      }
      await move()
      expect(await readFile(at(to, plain), 'utf8')).toBe(kept)
      expect(await readFile(at(to, rewind), 'utf8')).toBe('rewound\n')
    }
  )

  it('brings the compressed rollout along', async () => {
    await rollout(from, 'source')
    await move()
    expect(await readFile(at(to), 'utf8')).toBe('source')
  })

  it('brings the plain rollout another home kept appending to, not a stale compressed one', async () => {
    await rollout(from, 'stale', compressed, 1_000)
    await rollout(join(root, 'home', '.codex'), 'current', plain, 2_000)
    await move()
    expect(await readFile(at(to, plain), 'utf8')).toBe('current')
    await expect(readFile(at(to))).rejects.toThrow('ENOENT')
  })

  it('extends an older plain target with a newer plain extension, keeps a newer target, and preserves hard links', async () => {
    await rollout(to, 'turn-1\n', plain, 1_000)
    await rollout(from, 'turn-1\nturn-2\n', plain, 2_000)
    await move()
    expect(await readFile(at(to, plain), 'utf8')).toBe('turn-1\nturn-2\n')
    expect(await readFile(at(from, plain), 'utf8')).toBe('turn-1\nturn-2\n')

    // Hard-linked files stay the same inode with no copy.
    await rm(at(to, plain))
    await rm(at(from, plain))
    await rollout(from, 'shared-turn\n', plain, 2_000)
    await mkdir(dirname(at(to, plain)), { recursive: true })
    await link(at(from, plain), at(to, plain))
    const beforeIno = (await stat(at(to, plain), { bigint: true })).ino
    await move()
    expect((await stat(at(to, plain), { bigint: true })).ino).toBe(beforeIno)

    // Older source never replaces a newer target, even with a newer mtime.
    await rm(at(to, plain))
    await rm(at(from, plain))
    await rollout(to, 'turn-1\nturn-2\n', plain, 1_000)
    await rollout(from, 'turn-1\n', plain, 5_000)
    await move()
    expect(await readFile(at(to, plain), 'utf8')).toBe('turn-1\nturn-2\n')
  })

  it.each([
    ['one\nother\n', 'one\nother\n'],
    ['one\ntw', 'one\ntwo\n']
  ])('only completes a byte prefix (%j)', async (target, expected) => {
    await rollout(to, target, plain)
    await rollout(from, 'one\ntwo\n', plain)
    await move()
    expect(await readFile(at(to, plain), 'utf8')).toBe(expected)
    expect(await readFile(at(from, plain), 'utf8')).toBe('one\ntwo\n')
  })

  it('keeps the file while coordination is busy or unavailable, then retries safely', async () => {
    await rollout(to, 'one\n', plain)
    await rollout(from, 'one\ntwo\n', plain)
    const locks = join(to, WRITER_LOCKS)
    const release = await holdThreadLock(join(locks, `${thread}.lock`))
    try {
      await move()
      expect(await readFile(at(to, plain), 'utf8')).toBe('one\n')
    } finally {
      await release()
    }
    await rm(locks, { recursive: true })
    await move()
    expect(await readFile(at(to, plain), 'utf8')).toBe('one\n')
    await mkdir(locks)
    await move()
    expect(await readFile(at(to, plain), 'utf8')).toBe('one\ntwo\n')
  })

  it.each([
    [plain, compressed],
    [compressed, plain],
    [compressed, compressed]
  ])('checks decoded turns from %s against %s despite clock skew', async (source, target) => {
    const encode = (name: string, text: string) =>
      name === plain ? Buffer.from(text) : zstdCompressSync(text)
    await rollout(to, encode(target, 'one\nlocal\n'), target)
    await rollout(from, encode(source, 'one\ntwo\n'), source, 3000)
    await move()
    const actual = await readFile(at(to, target))
    const expected = encode(target, 'one\nlocal\n')
    expect(actual.length).toBe(expected.length)
    expect(actual.equals(expected)).toBe(true)
    await rollout(to, encode(target, 'one\n'), target, 5000)
    await move()
    if (target === compressed) {
      const kept = await readFile(at(to))
      const original = encode(target, 'one\n')
      expect(kept.length).toBe(original.length)
      expect(kept.equals(original)).toBe(true)
    }
    expect(await readFile(at(to, plain), 'utf8')).toBe('one\ntwo\n')
  })

  it.skipIf(process.platform === 'win32')(
    'leaves a bridged target attached and resumes',
    async () => {
      await rollout(from, 'one\ntwo\n', plain)
      await rollout(root, 'one\n', plain)
      await mkdir(dirname(at(to, plain)), { recursive: true })
      await symlink(at(root, plain), at(to, plain))
      await move()
      expect((await lstat(at(to, plain))).isSymbolicLink()).toBe(true)
      expect(await readFile(at(to, plain), 'utf8')).toBe('one\n')
    }
  )
})

// Holds a thread lock the way Codex does: flock on macOS and Linux, LockFileEx on Windows.
async function holdThreadLock(lock: string): Promise<() => Promise<void>> {
  const windows = process.platform === 'win32'
  const holder = spawnProcess({
    program: windows ? 'powershell.exe' : '/usr/bin/perl',
    args: windows
      ? [
          '-NoProfile',
          '-Command',
          "$l = [IO.File]::Open($env:LOCK, 'OpenOrCreate', 'ReadWrite', 'ReadWrite, Delete'); $l.Lock(0, 1); [Console]::Out.WriteLine('locked'); [void][Console]::In.ReadLine()"
        ]
      : [
          '-MFcntl=:flock',
          '-e',
          'open(my $l, "+>>", $ARGV[0]) or die; flock($l, LOCK_EX) or die; $| = 1; print "locked\\n"; <STDIN>',
          lock
        ],
    env: { ...process.env, LOCK: lock },
    stdio: 'pipe'
  })
  const closed = new Promise((resolve) => holder.once('close', resolve))
  const ready = await createInterface({ input: holder.stdout })[Symbol.asyncIterator]().next()
  expect(ready.value).toBe('locked')
  return async () => {
    holder.stdin.end()
    await closed
  }
}

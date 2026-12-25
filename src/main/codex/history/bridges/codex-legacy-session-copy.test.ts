import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
  writeSync
} from 'node:fs'
import { spawn, spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import type * as NodeFsPromises from 'node:fs/promises'
import { syncSystemCodexSessionsIntoManagedHomeIncrementally } from './codex-session-bridge'
import { prepareCodexAccountRestartResume } from '../resume/codex-legacy-session-resume'

const renameHook = vi.hoisted((): { beforeAside: (() => void) | null; failAsideStat: boolean } => ({
  beforeAside: null,
  failAsideStat: false
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFsPromises>()
  return {
    ...actual,
    lstat: (...args: Parameters<typeof actual.lstat>) => {
      if (renameHook.failAsideStat && /\.orca-legacy-copy\.\d+$/.test(String(args[0]))) {
        renameHook.failAsideStat = false
        return Promise.reject(Object.assign(new Error('EIO: i/o error'), { code: 'EIO' }))
      }
      return actual.lstat(...args)
    },
    rename: async (from: string, to: string) => {
      if (String(to).includes('.orca-legacy-copy.')) {
        renameHook.beforeAside?.()
      }
      return actual.rename(from, to)
    }
  }
})

const THREAD_ID = '0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b'
const RELATIVE_PATH = join('2026', '05', '20', `rollout-2026-05-20T10-00-00-${THREAD_ID}.jsonl`)
const OLD_TURNS = '{"turn":1}\n'
const NEW_TURNS = '{"turn":2}\n'

let root: string
let systemHome: string
let copyPath: string
let sourcePath: string
let markerPath: string

function runtimeHome(): string {
  return join(root, 'user-data', 'codex-runtime-home', 'home')
}

function writeFile(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}

/** What a pre-2026-05-25 build left: a copy of the source, and a marker of both as copied. */
function legacyCopy(sourceText: string, copyText: string): void {
  writeFile(sourcePath, sourceText)
  writeFile(copyPath, copyText)
  const source = lstatSync(sourcePath)
  const copy = lstatSync(copyPath)
  writeFile(
    markerPath,
    JSON.stringify({
      sourcePath,
      sourceSize: source.size,
      sourceMtimeMs: source.mtimeMs,
      targetSize: copy.size,
      targetMtimeMs: copy.mtimeMs
    })
  )
}

/** The names a swap set the copy's own bytes aside under. */
function asides(): string[] {
  const name = basename(copyPath)
  return readdirSync(dirname(copyPath))
    .filter((entry) => entry.startsWith(`${name}.orca-legacy-copy.`) && !entry.endsWith('.probe'))
    .map((entry) => join(dirname(copyPath), entry))
}

// The held-lock tests stand in for Codex with a Perl flock holder.
const NO_PERL = process.platform === 'win32' || spawnSync('perl', ['-e', '1']).status !== 0

/** A Codex holding a thread's writer lock, as Codex does (flock); call the result to let go. */
async function holdThreadLock(home: string, threadId: string): Promise<() => void> {
  const holder = spawn('perl', [
    '-e',
    'use Fcntl qw(:flock); $| = 1; open(my $f, ">>", $ARGV[0]) or die; flock($f, LOCK_EX) or die; print "held\\n"; <STDIN>;',
    join(home, 'thread-writer-locks', `${threadId}.lock`)
  ])
  await new Promise((resolve, reject) => {
    holder.stdout.once('data', resolve)
    holder.once('error', reject)
  })
  return () => holder.stdin.end()
}

function bridgePass(): Promise<unknown> {
  return syncSystemCodexSessionsIntoManagedHomeIncrementally({ yieldMs: 0 }, systemHome)
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-legacy-session-copy-'))
  vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'user-data'))
  systemHome = join(root, 'real-codex-home')
  sourcePath = join(systemHome, 'sessions', RELATIVE_PATH)
  copyPath = join(runtimeHome(), 'sessions', RELATIVE_PATH)
  markerPath = join(runtimeHome(), '.orca-session-copies', `${RELATIVE_PATH}.json`)
  renameHook.beforeAside = null
  renameHook.failAsideStat = false
  // A Codex that keeps thread-writer locks ran in both homes, and holds none now.
  mkdirSync(join(runtimeHome(), 'thread-writer-locks'), { recursive: true })
  mkdirSync(join(systemHome, 'thread-writer-locks'), { recursive: true })
})

afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(root, { recursive: true, force: true })
})

describe('legacy session copy swap', () => {
  it('keeps writes from a Codex that still has the copy open', async () => {
    legacyCopy(OLD_TURNS + NEW_TURNS, OLD_TURNS)
    const writer = openSync(copyPath, 'a')
    try {
      await bridgePass()
      writeSync(writer, '{"late":true}\n')
    } finally {
      closeSync(writer)
    }

    expect(readFileSync(copyPath, 'utf-8')).toBe(OLD_TURNS + NEW_TURNS)
    expect(lstatSync(copyPath).ino).toBe(lstatSync(sourcePath).ino)
    expect(asides().map((path) => readFileSync(path, 'utf-8'))).toEqual([
      `${OLD_TURNS}{"late":true}\n`
    ])
    expect(existsSync(markerPath)).toBe(false)
  })

  it('keeps a copy holding lines its rewritten source lacks', async () => {
    legacyCopy(NEW_TURNS, OLD_TURNS)

    await bridgePass()

    expect(readFileSync(copyPath, 'utf-8')).toBe(OLD_TURNS)
    expect(lstatSync(copyPath).ino).not.toBe(lstatSync(sourcePath).ino)
    expect(asides()).toEqual([])
    // Older builds match the source by its exact path, so they skip this marker too.
    const kept = JSON.parse(readFileSync(markerPath, 'utf-8'))
    expect(kept.kept).toBe(true)
    expect(kept.sourcePath).not.toBe(sourcePath)
    expect(lstatSync(kept.sourcePath).ino).toBe(lstatSync(sourcePath).ino)
  })

  it.skipIf(NO_PERL)(
    'leaves a copy alone while a Codex holds its thread lock, and hides it from older builds',
    async () => {
      legacyCopy(OLD_TURNS + NEW_TURNS, OLD_TURNS)
      onTestFinished(await holdThreadLock(runtimeHome(), THREAD_ID))

      await bridgePass()

      expect(lstatSync(copyPath).ino).not.toBe(lstatSync(sourcePath).ino)
      // Older builds match the source by its exact path and would swap this copy destructively.
      expect(JSON.parse(readFileSync(markerPath, 'utf-8')).sourcePath).not.toBe(sourcePath)
    }
  )

  it('never renames over a rollout that replaced the copy in the last moment', async () => {
    legacyCopy(OLD_TURNS + NEW_TURNS, OLD_TURNS)
    renameHook.beforeAside = () => {
      writeFileSync(`${copyPath}.new`, '{"rewritten":true}\n')
      renameSync(`${copyPath}.new`, copyPath)
    }

    await bridgePass()

    expect(readFileSync(copyPath, 'utf-8')).toBe('{"rewritten":true}\n')
    // The name went back to what was moved; the attempt's aside name stays as a second name.
    expect(asides().map((path) => lstatSync(path).ino)).toEqual([lstatSync(copyPath).ino])
  })

  it('finishes a swap that stopped after moving the copy aside', async () => {
    legacyCopy(OLD_TURNS + NEW_TURNS, OLD_TURNS)
    const aside = `${copyPath}.orca-legacy-copy.1`
    writeFileSync(
      markerPath,
      JSON.stringify({ ...JSON.parse(readFileSync(markerPath, 'utf-8')), aside: basename(aside) })
    )
    renameSync(copyPath, aside)

    await bridgePass()

    expect(lstatSync(copyPath).ino).toBe(lstatSync(sourcePath).ino)
    expect(readFileSync(aside, 'utf-8')).toBe(OLD_TURNS)
    expect(existsSync(markerPath)).toBe(false)
  })

  it('gives back a copy moved aside with a late turn instead of linking its source there', async () => {
    legacyCopy(OLD_TURNS + NEW_TURNS, OLD_TURNS)
    const aside = `${copyPath}.orca-legacy-copy.1`
    writeFileSync(
      markerPath,
      JSON.stringify({ ...JSON.parse(readFileSync(markerPath, 'utf-8')), aside: basename(aside) })
    )
    // A Codex wrote a turn just before the move, then Orca quit before finishing the swap.
    writeFileSync(copyPath, `${OLD_TURNS}{"late":true}\n`)
    renameSync(copyPath, aside)

    await bridgePass()

    expect(readFileSync(copyPath, 'utf-8')).toBe(`${OLD_TURNS}{"late":true}\n`)
  })

  it('refuses an account restart onto the old copy once the chat continued past a swap', async () => {
    legacyCopy(OLD_TURNS + NEW_TURNS, OLD_TURNS)
    await bridgePass()
    writeFileSync(copyPath, `${OLD_TURNS}${NEW_TURNS}{"turn":3}\n`)
    const accountHome = join(root, 'account-home')
    writeFile(join(accountHome, 'sessions', RELATIVE_PATH), OLD_TURNS)

    await expect(
      prepareCodexAccountRestartResume({
        sourceHome: runtimeHome(),
        transcriptPath: copyPath,
        targetHome: accountHome,
        systemCodexHomePath: systemHome
      })
    ).rejects.toThrow()
  })
})

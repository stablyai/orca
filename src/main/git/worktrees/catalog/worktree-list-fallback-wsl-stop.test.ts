// Git <2.36 lists worktrees without -z, so Orca reads each linked worktree's admin files and stats
// its path itself. On a WSL project each is a touch of the share: once the read's distro may have
// stopped (`wsl -t` mid-read), the next touch would boot it again, so the read stops instead.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import type * as FsPromises from 'node:fs/promises'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

type Fake = { touches: string[]; stopOn: string | null; stopped: boolean; porcelain: string }

const fake = vi.hoisted((): Fake => ({ touches: [], stopOn: null, stopped: false, porcelain: '' }))

/** Logs each filesystem touch; the one named by `stopOn` is where `wsl -t` lands. */
function touched(touch: string): void {
  fake.touches.push(touch)
  if (touch === fake.stopOn) {
    fake.stopped = true
  }
}

vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof FsPromises>()
  const logged =
    <A extends unknown[], R>(name: string, run: (path: string, ...rest: A) => Promise<R>) =>
    (path: string, ...rest: A): Promise<R> => {
      touched(`${name} ${basename(String(path))}`)
      return run(path, ...rest)
    }
  return {
    ...fs,
    readFile: logged('readFile', fs.readFile),
    readdir: logged('readdir', fs.readdir),
    realpath: logged('realpath', fs.realpath),
    stat: logged('stat', fs.stat)
  }
})
vi.mock('../../command-runner/host-routing/git-capability-state', () => ({
  // Old Git: the -z listing is unsupported, so the fallback runs.
  withLocalGitCapabilityCacheForExecution: (
    _target: unknown,
    run: (capabilities: unknown) => Promise<unknown>
  ) =>
    run({
      runWithFallback: (_key: string, _primary: unknown, fallback: () => Promise<unknown>) =>
        fallback()
    })
}))
vi.mock('../../command-runner/git-exec-file', () => ({
  gitExecFileAsync: async () => ({ stdout: fake.porcelain, stderr: '' })
}))

import { WslDistroStoppedError } from '../../../wsl/filesystem/wsl-unc-access-gate'
import { withWslStopTripwire } from '../../../wsl/filesystem/wsl-stop-tripwire-scope'
import { readWorktreeList } from './worktree-list-reader'

let root = ''
let repo = ''

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'worktree-fallback-')))
  repo = join(root, 'repo')
  const admin = join(repo, '.git', 'worktrees', 'feature')
  mkdirSync(admin, { recursive: true })
  mkdirSync(join(root, 'feature'))
  writeFileSync(join(admin, 'gitdir'), `${join(root, 'feature', '.git')}\n`)
  const head = 'a'.repeat(40)
  fake.porcelain = [
    `worktree ${repo}\nHEAD ${head}\nbranch refs/heads/main\n`,
    `worktree ${join(root, 'feature')}\nHEAD ${head}\nbranch refs/heads/feature\n`
  ].join('\n')
  fake.touches.length = 0
  fake.stopOn = null
  fake.stopped = false
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

/** Reads as the branch read does: inside its stop tripwire. */
function readInsideTripwire() {
  return withWslStopTripwire(
    () => {
      if (fake.stopped) {
        throw new WslDistroStoppedError('Fake', { retryStartsIt: false })
      }
    },
    () => readWorktreeList(repo)
  )
}

// The fallback's touches in order: common dir, admin listing, each registration's backlink and lock.
it.each([
  'stat .git',
  'readFile commondir',
  'realpath .git',
  'readdir worktrees',
  'readFile gitdir'
])('touches nothing after a stop noted at %s', async (stopOn) => {
  fake.stopOn = stopOn
  await expect(readInsideTripwire()).rejects.toMatchObject({ code: 'WSL_DISTRO_STOPPED' })
  expect(fake.touches.at(-1)).toBe(stopOn)
})

it('stats no linked worktree once the distro may have stopped while reading its locks', async () => {
  fake.stopOn = 'readFile locked'
  await expect(readInsideTripwire()).rejects.toMatchObject({ code: 'WSL_DISTRO_STOPPED' })
  expect(fake.touches).not.toContain('stat feature')
})

it('lists and probes every linked worktree while the distro keeps running', async () => {
  const worktrees = await readInsideTripwire()
  expect(worktrees.map((worktree) => worktree.branch)).toEqual([
    'refs/heads/main',
    'refs/heads/feature'
  ])
  expect(fake.touches).toContain('stat feature')
})

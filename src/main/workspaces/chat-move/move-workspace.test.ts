import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  truncateSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import {
  closeTestStores,
  createStore,
  makeRepo,
  testState
} from '../../persistence/persistence-test-harness'
import {
  clearMoveTrials,
  packMoveBundle,
  readBranchCommits,
  readHeldCommits,
  tryMoveBundle
} from './move-bundle'
import { MoveGit, withMoveGit } from './move-git'
import { readMoveState } from './move-snapshot'
import { createMoveWorkspace } from './move-workspace'

installRealWorkerThreadChildProcesses()
let dir: string, source: string, project: string, bundle: string
function git(cwd: string, ...args: string[]) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: join(dir, 'no-global'),
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_OPTIONAL_LOCKS: '0'
    }
  }).trim()
}
function target() {
  return {
    repo: makeRepo({ id: 'project', path: project }),
    settings: { workspaceDir: join(dir, 'workspaces'), nestWorkspaces: true },
    baseRef: 'origin/main',
    store: createStore()
  }
}
const held = () => [git(project, 'rev-parse', 'refs/remotes/origin/main')]
function state(path: string) {
  return [
    git(path, 'rev-parse', 'HEAD'),
    git(path, 'status', '--porcelain'),
    git(path, 'diff', '--binary'),
    git(path, 'diff', '--cached', '--binary')
  ]
}
function originals(path: string) {
  return ['config', 'index', 'HEAD'].map((file) => readFileSync(join(path, '.git', file)))
}
beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'move-git-')))
  testState.dir = join(dir, 'profile')
  source = join(dir, 'source')
  project = join(dir, 'destination')
  bundle = join(dir, 'out.bundle')
  mkdirSync(source)
  git(source, 'init', '-q')
  git(source, 'symbolic-ref', 'HEAD', 'refs/heads/main')
  git(source, 'config', 'user.name', 'Tester')
  git(source, 'config', 'user.email', 'tester@example.invalid')
  writeFileSync(join(source, '.gitignore'), '.env\n')
  for (const name of ['edit', 'delete', 'rename']) {
    writeFileSync(join(source, name), `${name}\n`)
  }
  git(source, 'add', '.')
  git(source, 'commit', '-qm', 'shared')
  git(source, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
  git(dir, 'clone', '-q', source, project)
  git(source, 'checkout', '-qb', 'topic')
  writeFileSync(join(source, 'edit'), 'unpushed\n')
  git(source, 'commit', '-qam', 'local')
  writeFileSync(join(source, 'edit'), 'staged\n')
  git(source, 'add', 'edit')
  git(source, 'mv', 'rename', 'new name')
  writeFileSync(join(source, 'edit'), 'unstaged\n')
  rmSync(join(source, 'delete'))
  writeFileSync(join(source, 'new'), 'new\n')
  writeFileSync(join(source, 'planned'), 'planned\n')
  git(source, 'add', '-N', 'planned')
  writeFileSync(join(source, '.env'), 'private\n')
})
afterEach(async () => {
  vi.restoreAllMocks()
  await closeTestStores()
  rmSync(dir, { recursive: true, force: true })
})

it('keeps both versions of a partly staged file, local history and a taken branch intact', async () => {
  git(project, 'branch', 'topic')
  const taken = git(project, 'rev-parse', 'topic')
  const before = originals(source)
  const destination = originals(project)
  const { bundle: info, state: packed } = await packMoveBundle(source, bundle, held(), randomUUID())
  expect(await readMoveState(source)).toEqual(packed)
  const { path, branch } = await createMoveWorkspace(target(), bundle, info)
  expect(branch).toBe('topic-2')
  expect(git(project, 'rev-parse', 'topic')).toBe(taken)
  expect(state(path)).toEqual(state(source))
  expect(git(path, 'status', '--porcelain')).toContain(' A planned')
  expect(git(path, 'show', ':edit')).toBe('staged')
  expect(readFileSync(join(path, 'edit'), 'utf8').trim()).toBe('unstaged')
  expect(readFileSync(join(path, 'new'), 'utf8').trim()).toBe('new')
  expect(existsSync(join(path, '.env'))).toBe(false)
  expect(originals(source)).toEqual(before)
  expect(originals(project)).toEqual(destination)
  writeFileSync(join(source, 'new'), 'saved after packing\n')
  expect(await readMoveState(source)).not.toEqual(packed)
})

it.each(['source', 'project'])('arrives when only the %s has not fetched yet', async (behind) => {
  const ahead = behind === 'source' ? project : source
  const base = git(ahead, 'rev-parse', 'refs/remotes/origin/main')
  const tree = git(ahead, 'rev-parse', `${base}^{tree}`)
  const identity = ['-c', 'user.name=Tester', '-c', 'user.email=tester@example.invalid']
  const newer = git(ahead, ...identity, 'commit-tree', tree, '-p', base, '-m', 'newer')
  git(ahead, 'update-ref', 'refs/remotes/origin/main', newer)
  if (behind === 'project') {
    git(source, 'reset', '-q', '--soft', newer)
  }
  const commits = await withMoveGit(source, readBranchCommits)
  const known = await withMoveGit(project, (it) => readHeldCommits(it, commits))
  const { bundle: info } = await packMoveBundle(source, bundle, known, randomUUID())
  expect(git(source, 'bundle', 'verify', bundle)).toContain(base)
  const { path } = await createMoveWorkspace(target(), bundle, info)
  expect(state(path)).toEqual(state(source))
})

it('leaves a branch without a first commit to the workspace that is on it', async () => {
  git(project, 'switch', '-q', '--orphan', 'topic')
  const { bundle: info } = await packMoveBundle(source, bundle, held(), randomUUID())
  expect((await createMoveWorkspace(target(), bundle, info)).branch).toBe('topic-2')
  expect(() => git(project, 'rev-parse', '--verify', '--quiet', 'HEAD')).toThrow('Command failed')
})

it('rejects a broken pack before adding objects or refs to the destination', async () => {
  const { bundle: info } = await packMoveBundle(source, bundle, held(), randomUUID())
  const refs = git(project, 'show-ref')
  const objects = git(project, 'count-objects', '-v')
  truncateSync(bundle, readFileSync(bundle).length - 10)
  await expect(createMoveWorkspace(target(), bundle, info)).rejects.toMatchObject({
    reason: 'invalid'
  })
  expect(git(project, 'show-ref')).toBe(refs)
  expect(git(project, 'count-objects', '-v')).toBe(objects)
})

it('arrives again beside whatever an interrupted arrival left and remembers only a finished one', async () => {
  const { bundle: info } = await packMoveBundle(source, bundle, held(), randomUUID())
  const place = target()
  const arrive = () => createMoveWorkspace(place, bundle, info)
  const root = join(dir, 'workspaces')
  writeFileSync(root, 'in the way')
  await expect(arrive()).rejects.toMatchObject({ reason: 'invalid' })
  rmSync(root)
  const personal = join(root, 'destination', 'topic')
  mkdirSync(join(root, 'destination'), { recursive: true })
  git(project, 'worktree', 'add', '-q', '--no-checkout', '-b', 'personal', personal)
  writeFileSync(join(personal, 'only'), 'staged only\n')
  git(personal, 'add', 'only')
  rmSync(join(personal, 'only'))
  const { path, branch } = await arrive()
  expect(branch).toBe('topic-2')
  expect(state(path)).toEqual(state(source))
  expect(git(personal, 'show', ':only')).toBe('staged only')
  git(path, 'switch', '-qc', 'mine')
  writeFileSync(join(path, 'edit'), 'later work\n')
  expect((await arrive()).path).toBe(path)
  expect(readFileSync(join(path, 'edit'), 'utf8')).toBe('later work\n')
  expect(Object.keys(place.store.getAllWorktreeMeta())).toEqual([`project::${path}`])
  rmSync(path, { recursive: true })
  git(dir, 'clone', '-q', source, path)
  await expect(arrive()).rejects.toMatchObject({ reason: 'changed' })
})

it('keeps what someone stages while the index is prepared', async () => {
  const { bundle: info } = await packMoveBundle(source, bundle, held(), randomUUID())
  const run = MoveGit.prototype.run
  let staged = ''
  vi.spyOn(MoveGit.prototype, 'run').mockImplementation(async function (this: MoveGit, ...args) {
    const result = await run.apply(this, args)
    if (args[0].includes('add') && args[0].includes('-N')) {
      staged = this.cwd
      writeFileSync(join(staged, 'edit'), 'their version\n')
      git(staged, 'add', 'edit')
      writeFileSync(join(staged, 'edit'), 'unstaged\n')
    }
    return result
  })
  await expect(createMoveWorkspace(target(), bundle, info)).rejects.toMatchObject({
    reason: 'changed'
  })
  expect(git(staged, 'show', ':edit')).toBe('their version')
})

it('tries a pack beside a working agent and writes nothing into the project', async () => {
  const trials = join(dir, 'trials')
  mkdirSync(join(trials, 'left by a killed Orca'), { recursive: true })
  await clearMoveTrials(trials)
  const run = MoveGit.prototype.run
  let touched = 0
  vi.spyOn(MoveGit.prototype, 'run').mockImplementation(async function (this: MoveGit, ...args) {
    const result = await run.apply(this, args)
    if (args[0].includes('add')) {
      utimesSync(join(source, '.git', 'index'), 1, ++touched)
    }
    return result
  })
  const before = [git(source, 'show-ref'), git(source, 'count-objects', '-v')]
  await tryMoveBundle(source, held(), trials, new AbortController().signal)
  expect(touched).toBe(1)
  expect([git(source, 'show-ref'), git(source, 'count-objects', '-v')]).toEqual(before)
  expect(readdirSync(trials)).toEqual([])
})

it('keeps filtered data off the wire', async () => {
  writeFileSync(join(source, '.gitattributes'), 'new filter=private\n')
  git(source, 'config', 'filter.private.required', 'true')
  await expect(packMoveBundle(source, bundle, held(), randomUUID())).rejects.toMatchObject({
    reason: 'filter'
  })
  expect(existsSync(bundle)).toBe(false)
})

import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  truncateSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { mergeWorktreeMetaForWrite } from '../../persistence/loading-store/worktree-metadata/worktree-meta-write-normalization'
import { packMoveBundle } from './move-bundle'
import { readMoveState, sameMoveState } from './move-snapshot'
import { prepareMoveWorkspace } from './move-workspace'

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
function target(path: string) {
  return {
    repo: { id: 'project', path },
    settings: { workspaceDir: join(dir, 'workspaces'), nestWorkspaces: true },
    store: {
      setWorktreeMeta: () => mergeWorktreeMetaForWrite(undefined, {}),
      removeWorktreeMeta: () => {}
    }
  }
}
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
  dir = mkdtempSync(join(tmpdir(), 'move-git-'))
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
  writeFileSync(join(source, '.env'), 'private\n')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

it('keeps both versions of a partly staged file, local history and a taken branch intact', async () => {
  git(project, 'branch', 'topic')
  const taken = git(project, 'rev-parse', 'topic')
  const before = originals(source),
    destination = originals(project)
  const info = await packMoveBundle(source, bundle, 'origin')
  const { path, branch } = await (
    await prepareMoveWorkspace(target(project), bundle, info)
  ).install()
  expect(branch).toBe('topic-2')
  expect(git(project, 'rev-parse', 'topic')).toBe(taken)
  expect(state(path)).toEqual(state(source))
  expect(git(path, 'show', ':edit')).toBe('staged')
  expect(readFileSync(join(path, 'edit'), 'utf8').trim()).toBe('unstaged')
  expect(readFileSync(join(path, 'new'), 'utf8').trim()).toBe('new')
  expect(existsSync(join(path, '.env'))).toBe(false)
  expect(originals(source)).toEqual(before)
  expect(originals(project)).toEqual(destination)
})

it('rejects a broken pack before adding objects or refs to the destination', async () => {
  const info = await packMoveBundle(source, bundle, 'origin')
  const refs = git(project, 'show-ref')
  const objects = git(project, 'count-objects', '-v')
  truncateSync(bundle, readFileSync(bundle).length - 10)
  await expect(prepareMoveWorkspace(target(project), bundle, info)).rejects.toMatchObject({
    reason: 'invalid'
  })
  expect(git(project, 'show-ref')).toBe(refs)
  expect(git(project, 'count-objects', '-v')).toBe(objects)
})

it('rechecks edits and activity at install and only replaces the unchanged idle copy once', async () => {
  const left = await packMoveBundle(source, bundle, 'origin')
  const { path } = await (await prepareMoveWorkspace(target(project), bundle, left)).install()
  writeFileSync(join(path, 'edit'), 'returning\n')
  const back = await packMoveBundle(path, `${bundle}.back`, 'origin')
  let busy = false
  const previous = { path: source, left, hasRunningAgent: async () => busy }
  const prepare = () => prepareMoveWorkspace(target(source), `${bundle}.back`, back, previous)
  const changed = await prepare()
  writeFileSync(join(source, 'mine'), 'keep\n')
  expect(sameMoveState(await readMoveState(source), left)).toBe(false)
  expect((await changed.install()).reused).toBe(false)
  expect(readFileSync(join(source, 'mine'), 'utf8')).toBe('keep\n')
  rmSync(join(source, 'mine'))
  const active = await prepare()
  busy = true
  expect((await active.install()).reused).toBe(false)
  expect(readFileSync(join(source, 'edit'), 'utf8')).toBe('unstaged\n')
  busy = false
  const idle = await prepare()
  expect((await idle.install()).path).toBe(source)
  expect((await idle.install()).path).toBe(source)
  expect(state(source)).toEqual(state(path))
  expect(readFileSync(join(source, '.env'), 'utf8')).toBe('private\n')
})

it('keeps filtered data off the wire and leaves an edited preparation alone on cancel', async () => {
  const info = await packMoveBundle(source, bundle, 'origin')
  const prepared = await prepareMoveWorkspace(target(project), bundle, info)
  if (!prepared.workspace) {
    throw new Error('Expected new checkout')
  }
  const edit = join(prepared.workspace.path, 'mine')
  writeFileSync(edit, 'keep')
  expect(await prepared.discard()).toBe(false)
  expect(readFileSync(edit, 'utf8')).toBe('keep')
  rmSync(edit)
  expect(await prepared.discard()).toBe(true)
  expect(existsSync(prepared.workspace.path)).toBe(false)
  writeFileSync(join(source, '.gitattributes'), 'new filter=private\n')
  git(source, 'config', 'filter.private.required', 'true')
  await expect(packMoveBundle(source, `${bundle}.filtered`, 'origin')).rejects.toMatchObject({
    reason: 'filter'
  })
  expect(existsSync(`${bundle}.filtered`)).toBe(false)
})

import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  getDiscardAllPaths,
  getRenameSources,
  getStageAllPaths
} from '../../../../shared/source-control/listing/source-control-discard-all-sequence'
import { getStatus } from '../status/status-read'
import { bulkDiscardChanges, discardChanges } from './discard-changes'
import { bulkStageFiles } from './staging'

const CONTENT = 'one\ntwo\nthree\nfour\nfive\n'

describe('unstaged rename rows against a real repository', () => {
  let repo: string

  function git(...args: string[]): string {
    return execFileSync('git', args, { cwd: repo, encoding: 'utf8' })
  }

  function write(name: string, content: string): void {
    writeFileSync(path.join(repo, name), content)
  }

  async function entries() {
    return (await getStatus(repo, { includeLineStats: false })).entries
  }

  beforeEach(() => {
    repo = mkdtempSync(path.join(tmpdir(), 'orca-unstaged-rename-'))
    git('init', '-q')
    git('config', 'user.email', 'test@example.com')
    git('config', 'user.name', 'Test User')
    // Git for Windows defaults to core.autocrlf=true, which would rewrite the bytes asserted here.
    git('config', 'core.autocrlf', 'false')
    git('config', 'status.renames', 'true')
    // An inherited global core.hooksPath would run the developer's hooks on the fixture commits.
    git('config', 'core.hooksPath', path.join(repo, '.git', 'no-hooks'))
    write('a.txt', CONTENT)
    git('add', '.')
    git('commit', '-qm', 'init')
  })

  afterEach(() => {
    rmSync(repo, { recursive: true, force: true })
  })

  function addIntentToAddRename(): void {
    renameSync(path.join(repo, 'a.txt'), path.join(repo, 'b.txt'))
    git('add', '-N', 'b.txt')
  }

  /** Stages every listed row the way the panel does. */
  async function listThenStageAll(root = repo, beforeStage?: () => void): Promise<void> {
    const { entries: rows } = await getStatus(root, { includeLineStats: false })
    const paths = [...getStageAllPaths(rows, 'unstaged'), ...getStageAllPaths(rows, 'untracked')]
    beforeStage?.()
    await bulkStageFiles(root, paths, { renameSources: getRenameSources(rows, paths) })
  }

  it('Stage All records the move instead of a copy', async () => {
    addIntentToAddRename()
    await listThenStageAll()
    expect(git('status', '--porcelain')).toBe('R  a.txt -> b.txt\n')
    git('commit', '-qm', 'move')
    expect(git('ls-tree', '--name-only', 'HEAD').split('\n')).toEqual(['b.txt', ''])
  })

  it('stages the other files when the old path was already staged', async () => {
    addIntentToAddRename()
    write('c.txt', 'new\n')
    await listThenStageAll(repo, () => git('rm', '-q', '--cached', 'a.txt'))
    expect(git('status', '--porcelain')).toBe('R  a.txt -> b.txt\nA  c.txt\n')
  })

  it('keeps an old file recreated since the row was listed in the index', async () => {
    addIntentToAddRename()
    await listThenStageAll(repo, () => write('a.txt', 'recreated\n'))
    expect(git('status', '--porcelain')).toBe(' M a.txt\nA  b.txt\n')
  })

  it.skipIf(process.platform === 'win32')(
    'records a folder move that left a symlink at the old name',
    async () => {
      mkdirSync(path.join(repo, 'old'))
      git('mv', 'a.txt', 'old/a.txt')
      git('commit', '-qm', 'into a folder')
      renameSync(path.join(repo, 'old'), path.join(repo, 'new'))
      symlinkSync('new', path.join(repo, 'old'))
      git('add', '-N', 'new/a.txt')
      await listThenStageAll()
      expect(git('status', '--porcelain')).toBe('R  old/a.txt -> new/a.txt\nA  old\n')
    }
  )

  it('stages a rename below the workspace folder, and only the new file when the old one is outside', async () => {
    const workspace = path.join(repo, 'workspace')
    mkdirSync(workspace)
    write('workspace/inside.txt', `${CONTENT}inside\ninside\ninside\ninside\n`)
    git('add', '.')
    git('commit', '-qm', 'workspace')
    renameSync(path.join(repo, 'a.txt'), path.join(workspace, 'b.txt'))
    renameSync(path.join(workspace, 'inside.txt'), path.join(workspace, 'moved.txt'))
    git('add', '-N', 'workspace/b.txt', 'workspace/moved.txt')
    await listThenStageAll(workspace)
    expect(git('status', '--porcelain', '--no-renames')).toBe(
      ' D a.txt\nA  workspace/b.txt\nD  workspace/inside.txt\nA  workspace/moved.txt\n'
    )
  })

  describe.each(['single', 'bulk'] as const)('%s discard of the listed row', (kind) => {
    async function listThenDiscard(beforeDiscard?: () => void): Promise<void> {
      const listed = getDiscardAllPaths(await entries(), 'unstaged')
      beforeDiscard?.()
      await (kind === 'single' ? discardChanges(repo, listed[0]) : bulkDiscardChanges(repo, listed))
      expect(existsSync(path.join(repo, 'b.txt'))).toBe(false)
    }

    it('undoes the move', async () => {
      addIntentToAddRename()
      await listThenDiscard()
      expect(git('status', '--porcelain')).toBe('')
      expect(readFileSync(path.join(repo, 'a.txt'), 'utf8')).toBe(CONTENT)
    })

    it('keeps an old file recreated since the row was listed', async () => {
      addIntentToAddRename()
      await listThenDiscard(() => write('a.txt', 'recreated\n'))
      expect(readFileSync(path.join(repo, 'a.txt'), 'utf8')).toBe('recreated\n')
    })
  })

  // Git writes and rescans a 22,000-entry index here.
  it('undoes the move when the status of other changes exceeds 10 MiB', async () => {
    const blob = git('rev-parse', 'HEAD:a.txt').trim()
    const folder = 'd'.repeat(200)
    const deleted = Array.from(
      { length: 22_000 },
      (_, index) => `100644 ${blob}\t${folder}/${'f'.repeat(200)}${index}\n`
    )
    execFileSync('git', ['update-index', '--index-info'], { cwd: repo, input: deleted.join('') })
    addIntentToAddRename()
    git('config', 'status.renameLimit', '1')
    await discardChanges(repo, 'b.txt')
    expect(readFileSync(path.join(repo, 'a.txt'), 'utf8')).toBe(CONTENT)
  }, 30_000)

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'reports an old file that could not be restored',
    async () => {
      const folder = path.join(repo, 'old')
      mkdirSync(folder)
      git('mv', 'a.txt', 'old/a.txt')
      git('commit', '-qm', 'into a folder')
      renameSync(path.join(folder, 'a.txt'), path.join(repo, 'b.txt'))
      git('add', '-N', 'b.txt')
      chmodSync(folder, 0o555)
      await expect(discardChanges(repo, 'b.txt')).rejects.toThrow('Permission denied')
    }
  )

  it('keeps the unstaged row of a staged rename to its own path', async () => {
    git('mv', 'a.txt', 'b.txt')
    write('b.txt', `${CONTENT}six\n`)
    const rows = await entries()
    expect(rows.find((row) => row.area === 'unstaged')).toMatchObject({
      path: 'b.txt',
      status: 'modified'
    })
    expect(getRenameSources(rows, ['b.txt'])).toEqual([])
    expect(getDiscardAllPaths(rows, 'unstaged')).toEqual(['b.txt'])
    await bulkStageFiles(repo, ['b.txt'])
    expect(git('status', '--porcelain')).toBe('R  a.txt -> b.txt\n')
  })
})

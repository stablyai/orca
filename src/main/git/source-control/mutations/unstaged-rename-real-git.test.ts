import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  getDiscardAllPaths,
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
    write('a.txt', CONTENT)
    write('plain.txt', 'plain\n')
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

  it('reports an intent-to-add rename as one unstaged renamed row with its old path', async () => {
    addIntentToAddRename()
    expect(await entries()).toMatchObject([
      { path: 'b.txt', oldPath: 'a.txt', status: 'renamed', area: 'unstaged' }
    ])
  })

  it('Stage All records the move instead of a copy', async () => {
    addIntentToAddRename()
    await bulkStageFiles(repo, getStageAllPaths(await entries(), 'unstaged'))
    expect(git('status', '--porcelain')).toBe('R  a.txt -> b.txt\n')
    git('commit', '-qm', 'move')
    expect(git('ls-tree', '--name-only', 'HEAD').split('\n')).toEqual(['b.txt', 'plain.txt', ''])
  })

  it.each([
    ['Discard All', async (paths: string[]) => bulkDiscardChanges(repo, paths)],
    [
      'row Discard',
      async (paths: string[]) => {
        for (const filePath of paths) {
          await discardChanges(repo, filePath)
        }
      }
    ]
  ])('%s restores the old file and removes the new one', async (_name, discard) => {
    addIntentToAddRename()
    await discard(getDiscardAllPaths(await entries(), 'unstaged'))
    expect(git('status', '--porcelain')).toBe('')
    expect(readFileSync(path.join(repo, 'a.txt'), 'utf8')).toBe(CONTENT)
    expect(existsSync(path.join(repo, 'b.txt'))).toBe(false)
  })

  it('keeps a plain modified row to its own path', async () => {
    write('plain.txt', 'changed\n')
    const rows = await entries()
    expect(getStageAllPaths(rows, 'unstaged')).toEqual(['plain.txt'])
    expect(getDiscardAllPaths(rows, 'unstaged')).toEqual(['plain.txt'])
    await bulkStageFiles(repo, ['plain.txt'])
    expect(git('status', '--porcelain')).toBe('M  plain.txt\n')
  })

  it('keeps the unstaged row of a staged rename to its own path', async () => {
    git('mv', 'a.txt', 'b.txt')
    write('b.txt', `${CONTENT}six\n`)
    const rows = await entries()
    expect(rows.find((row) => row.area === 'unstaged')).toMatchObject({
      path: 'b.txt',
      status: 'modified'
    })
    expect(getStageAllPaths(rows, 'unstaged')).toEqual(['b.txt'])
    expect(getDiscardAllPaths(rows, 'unstaged')).toEqual(['b.txt'])
    await bulkStageFiles(repo, ['b.txt'])
    expect(git('status', '--porcelain')).toBe('R  a.txt -> b.txt\n')
  })
})

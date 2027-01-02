import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, it, vi } from 'vitest'
import { git } from '../../git/worktrees/catalog/core-worktree-repo.test-fixture'
import { compareWithSource, prepareUpdate } from './carry-commits'
import { createJob } from './update-folder'

vi.mock('../../credentials/orca-user-directory', () => ({ orcaUserDir: () => root }))
let root: string

it('keeps later commits and blocks dirty files or rewritten history after a rebuild', async () => {
  root = mkdtempSync(join(tmpdir(), 'orca-carry-'))
  vi.stubEnv('GIT_ALLOW_PROTOCOL', 'file')
  const checkout = join(root, 'source')
  const remote = join(root, 'official')
  const commit = (cwd: string, subject: string): string => {
    git(cwd, ['commit', '--allow-empty', '-qm', subject])
    return git(cwd, ['rev-parse', 'HEAD'])
  }
  try {
    git(root, ['init', '-q', remote])
    git(remote, ['symbolic-ref', 'HEAD', 'refs/heads/main'])
    commit(remote, 'base')
    git(root, ['clone', '-q', remote, checkout])
    git(checkout, [
      'config',
      `url.${pathToFileURL(remote).href}.insteadOf`,
      'https://github.com/stablyai/orca.git'
    ])
    commit(remote, 'release')
    git(remote, ['tag', 'v1.0.1'])
    commit(remote, 'next')
    git(remote, ['tag', 'v1.0.2'])
    const source = { checkout, commit: commit(checkout, 'mine'), uncommitted: false }
    const first = createJob('1.0.1', '1.0.0', checkout)
    const signal = new AbortController().signal
    const { carried } = await prepareUpdate(first, source, signal, () => {})
    git(first.folder, ['cherry-pick', '--allow-empty', source.commit])
    const rebuilt = { ...source, commit: git(first.folder, ['rev-parse', 'HEAD']), carried }
    const ready = createJob('1.0.2', '1.0.1', checkout)
    Object.assign(ready, await prepareUpdate(ready, rebuilt, signal, () => {}))
    expect(await compareWithSource(ready, rebuilt)).toBeNull()
    git(checkout, ['commit', '--amend', '--allow-empty', '-qm', 'revised'])
    const mismatch = { problem: 'source-missing' }
    await expect(compareWithSource(ready, rebuilt)).rejects.toMatchObject(mismatch)
    const retry = () => prepareUpdate(ready, rebuilt, signal, () => {})
    await expect(retry()).rejects.toMatchObject(mismatch)
    writeFileSync(join(checkout, 'dirty'), 'unsaved')
    const dirty = { problem: 'uncommitted-changes', details: ['dirty'] }
    await expect(compareWithSource(ready, rebuilt)).rejects.toMatchObject(dirty)
    await expect(retry()).rejects.toMatchObject(dirty)
    await expect(
      compareWithSource({ ...ready, withoutUncommitted: true }, rebuilt)
    ).rejects.toMatchObject(mismatch)
    expect(readFileSync(join(checkout, 'dirty'), 'utf8')).toBe('unsaved')
    git(checkout, ['add', 'dirty'])
    commit(checkout, 'save dirty file')
    git(checkout, ['checkout', '-q', '-b', 'other', `${source.commit}^`])
    await expect(compareWithSource(ready, rebuilt)).rejects.toMatchObject(mismatch)
    git(checkout, ['checkout', '-q', '-b', 'restored', source.commit])
    await expect(
      compareWithSource(ready, { ...rebuilt, carried: undefined })
    ).rejects.toMatchObject(mismatch)
    commit(checkout, 'later')
    const next = () =>
      prepareUpdate(createJob('1.0.2', '1.0.1', checkout), rebuilt, signal, () => {})
    expect((await next()).commits?.map((c) => c.subject)).toEqual(['mine', 'later'])
    writeFileSync(join(checkout, 'dirty'), 'unsaved')
    await expect(next()).rejects.toMatchObject({
      problem: 'uncommitted-changes',
      details: ['dirty']
    })
  } finally {
    vi.unstubAllEnvs()
    rmSync(root, { recursive: true, force: true })
  }
})

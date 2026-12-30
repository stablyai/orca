import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { afterEach, expect, it, onTestFinished } from 'vitest'
import { bulkDiscardChanges, discardChanges } from './discard-changes'
import { guardTrackedRestore } from './tracked-restore-guard'

const repos: string[] = []

afterEach(async () => {
  await Promise.all(repos.splice(0).map((repo) => rm(repo, { recursive: true, force: true })))
})

async function createRepoWithTrackedFile(trackedPath: string): Promise<string> {
  const repo = await mkdtemp(path.join(tmpdir(), 'orca-restore-collision-'))
  repos.push(repo)
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' })
  git('init', '--quiet')
  git('config', 'core.autocrlf', 'false')
  await mkdir(path.dirname(path.join(repo, trackedPath)), { recursive: true })
  await writeFile(path.join(repo, trackedPath), 'original file\n')
  await writeFile(path.join(repo, '.gitignore'), '*.local\n')
  git('add', '.')
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'initial')
  return repo
}

it('keeps files inside a replacement directory on single-file and bulk restores', async () => {
  const repo = await createRepoWithTrackedFile('example/docs')
  const docs = path.join(repo, 'example', 'docs')
  const draft = path.join(docs, 'draft.md')
  const ignored = path.join(docs, 'notes.local')
  await rm(docs)
  await mkdir(docs)
  await writeFile(draft, 'draft content\n')
  await writeFile(ignored, 'ignored content\n')

  await expect(discardChanges(repo, 'example/docs')).rejects.toThrow('is in the way')
  await expect(bulkDiscardChanges(repo, ['example'])).rejects.toThrow('is in the way')
  await expect(bulkDiscardChanges(repo, ['example/docs', 'example/docs/draft.md'])).rejects.toThrow(
    'is in the way'
  )
  expect(await readFile(draft, 'utf8')).toBe('draft content\n')
  expect(await readFile(ignored, 'utf8')).toBe('ignored content\n')

  await rename(docs, path.join(repo, 'moved-docs'))
  await discardChanges(repo, 'example/docs')
  expect(await readFile(docs, 'utf8')).toBe('original file\n')
})

it('keeps an untracked file that replaced a parent folder of a tracked file', async () => {
  const repo = await createRepoWithTrackedFile('a/b')
  const replacement = path.join(repo, 'a')
  await rm(replacement, { recursive: true })
  await writeFile(replacement, 'untracked file\n')

  await expect(discardChanges(repo, 'a/b')).rejects.toThrow('"a" is in the way')
  await expect(bulkDiscardChanges(repo, ['a/b'])).rejects.toThrow('"a" is in the way')
  expect(await readFile(replacement, 'utf8')).toBe('untracked file\n')

  await bulkDiscardChanges(repo, ['a/b', 'a'])
  expect(await readFile(path.join(repo, 'a', 'b'), 'utf8')).toBe('original file\n')
})

it('keeps an untracked file that replaced the parent folder of a submodule', async () => {
  const repo = await createRepoWithTrackedFile('a/b')
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' })
  const commit = git('rev-parse', 'HEAD').trim()
  git('update-index', '--add', '--cacheinfo', `160000,${commit},libs/sub`)
  const replacement = path.join(repo, 'libs')
  await writeFile(replacement, 'untracked file\n')

  await expect(discardChanges(repo, 'libs/sub')).rejects.toThrow('"libs" is in the way')
  await expect(bulkDiscardChanges(repo, ['libs/sub'])).rejects.toThrow('"libs" is in the way')
  expect(await readFile(replacement, 'utf8')).toBe('untracked file\n')

  await bulkDiscardChanges(repo, ['libs/sub', 'libs'])
  expect((await stat(path.join(repo, 'libs', 'sub'))).isDirectory()).toBe(true)
})

it('restores over a replacement directory whose untracked files are all being discarded', async () => {
  const repo = await createRepoWithTrackedFile('docs')
  const docs = path.join(repo, 'docs')
  await rm(docs)
  await mkdir(path.join(docs, 'nested'), { recursive: true })
  await writeFile(path.join(docs, 'draft.md'), 'draft content\n')
  await writeFile(path.join(docs, 'nested', 'more.md'), 'more content\n')

  await bulkDiscardChanges(repo, ['docs', 'docs/draft.md', 'docs/nested/more.md'])
  expect(await readFile(docs, 'utf8')).toBe('original file\n')
})

it('matches backslash-separated Windows request paths against what is in the way', async () => {
  const repo = await mkdtemp(path.join(tmpdir(), 'orca-restore-collision-'))
  repos.push(repo)
  await mkdir(path.join(repo, 'docs', 'nested'), { recursive: true })
  await writeFile(path.join(repo, 'docs', 'draft.md'), 'draft content\n')
  await writeFile(path.join(repo, 'docs', 'nested', 'more.md'), 'more content\n')
  const realPlatform = process.platform
  Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
  onTestFinished(() => {
    Object.defineProperty(process, 'platform', { configurable: true, value: realPlatform })
  })

  const discardAll = guardTrackedRestore(
    repo,
    ['docs'],
    new Set(['docs']),
    {
      requestedPaths: ['docs', 'docs\\draft.md', 'docs\\nested\\'],
      untrackedPaths: ['docs\\nested\\']
    },
    {}
  )
  await expect(discardAll()).resolves.toBe(true)

  const keepDraft = guardTrackedRestore(
    repo,
    ['docs'],
    new Set(['docs']),
    { requestedPaths: ['docs', 'docs\\nested\\'], untrackedPaths: ['docs\\nested\\'] },
    {}
  )
  await expect(keepDraft()).rejects.toThrow('"docs" is in the way')
})

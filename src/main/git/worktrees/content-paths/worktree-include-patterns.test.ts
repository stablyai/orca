import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { parseOrcaYaml } from '#shared/workspace-setup/orca-yaml'
import { copyWorktreeIncludedFiles } from '../../../runtime/workspaces/task-folder/task-folder-include-copy'
import { resolveWorktreeIncludePaths } from './worktree-include-file'
import { searchScope, withoutLinkedWorktrees } from './worktree-include-patterns'

let repo: string

function git(...args: string[]): void {
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
    cwd: repo,
    stdio: 'pipe'
  })
}

function write(path: string, content = 'x'): void {
  mkdirSync(dirname(join(repo, path)), { recursive: true })
  writeFileSync(join(repo, path), content)
}

function resolveLines(...lines: string[]): Promise<string[]> {
  write('.worktreeinclude', lines.join('\n'))
  return resolveWorktreeIncludePaths(repo)
}

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'orca-worktree-include-'))
  git('init', '-q')
  write('.gitignore', '.envrc\n*.log\ngenerated-src/\nnode_modules/\n.agent/\n')
  for (const service of ['svc-a', 'svc-b']) {
    write(`${service}/src/main.ts`)
    write(`${service}/.envrc`)
    write(`${service}/generated-src/jooq/Table.java`)
    write(`${service}/generated-src/other/Skip.java`)
    write(`${service}/node_modules/pkg/.envrc`)
  }
  write('.envrc')
  write('debug.log')
  write('keep-out.log')
  write('.agent/settings.json')
  git('add', '.gitignore', 'svc-a/src', 'svc-b/src')
  git('commit', '-qm', 'init')
  write('notes.txt')
})

afterEach(() => {
  rmSync(repo, { recursive: true, force: true, maxRetries: 5 })
})

it('bounds wildcard-only directory scope to the pattern depth', () => {
  expect(
    searchScope(
      [
        { path: 'generated-a', isDirectory: true },
        { path: 'cache/nested', isDirectory: true }
      ],
      ['*/keep.txt'],
      24_000
    )
  ).toEqual([
    '--',
    '.',
    ':(exclude,glob)**/node_modules/**',
    ':(exclude,glob)generated-a/*/**',
    ':(exclude,glob)cache/nested/**'
  ])

  expect(
    searchScope(
      [
        { path: 'target', isDirectory: true },
        { path: 'other/bar', isDirectory: true },
        { path: 'foo/bar', isDirectory: true },
        { path: 'foo/bar/deep', isDirectory: true }
      ],
      ['foo/*/keep.txt'],
      24_000
    )
  ).toEqual([
    '--',
    '.',
    ':(exclude,glob)**/node_modules/**',
    ':(exclude,glob)target/**',
    ':(exclude,glob)other/bar/**',
    ':(exclude,glob)foo/bar/deep/**'
  ])

  expect(
    searchScope(
      [
        { path: 'root-dir', isDirectory: true },
        { path: 'root-dir/nested', isDirectory: true }
      ],
      ['*/*.txt'],
      24_000
    )
  ).toEqual([
    '--',
    '.',
    ':(exclude,glob)**/node_modules/**',
    ':(exclude,glob)root-dir/*/**',
    ':(exclude,glob)root-dir/nested/**'
  ])
})

it('includes ignored files matched by a wildcard-only parent directory', async () => {
  write('.gitignore', '.envrc\n*.log\ngenerated-src/\nnode_modules/\n.agent/\ngenerated-*/\n')
  write('generated-a/keep.txt')
  write('generated-a/vendored/deep/keep.txt')

  expect(await resolveLines('*/keep.txt')).toEqual(['generated-a/keep.txt'])
  // Another pattern must not copy files from deeper than the wildcard parent reaches.
  expect(await resolveLines('keep*.txt', '*/keep.txt')).toEqual(['generated-a/keep.txt'])
  expect(await resolveLines('keep*.txt', '*/config/**')).toEqual([])
})

it('searches an ignored folder named with literal brackets without opening unrelated folders', async () => {
  write('.gitignore', '\\[slug\\]/\n\\[id\\]/\n')
  write('svc-a/[slug]/post.json')
  write('svc-a/[id]/other.json')

  expect(await resolveLines('**/\\[slug\\]/*.json', '**/*.json')).toEqual([
    'svc-a/[slug]/post.json'
  ])
  expect(await resolveLines('**/[[]slug[]]/*.json')).toEqual(['svc-a/[slug]/post.json'])
  expect(await resolveLines('**/\\[slug\\]\\/*.json')).toEqual(['svc-a/[slug]/post.json'])
})

it('copies exactly the ignored paths the patterns name', async () => {
  expect(
    await resolveLines('**/.envrc', '**/generated-src/jooq/**', '*.log', '!keep-out.log')
  ).toEqual([
    '.envrc',
    'debug.log',
    'svc-a/.envrc',
    'svc-a/generated-src/jooq/Table.java',
    'svc-b/.envrc',
    'svc-b/generated-src/jooq/Table.java'
  ])
  // A new folder that is not itself ignored still contributes its ignored files.
  write('svc-new/.envrc')
  write('svc-new/main.ts')
  expect(await resolveLines('svc-n*/')).toEqual(['svc-new/.envrc'])
  // Untracked but not ignored, and tracked, files stay out.
  expect(await resolveLines('*.txt', '**/*.ts')).toEqual([])
  expect(await resolveLines('svc-*/node_modules/')).toEqual([
    'svc-a/node_modules',
    'svc-b/node_modules'
  ])
  write(' spaced.log')
  expect(await resolveLines('*.log')).toEqual([' spaced.log', 'debug.log', 'keep-out.log'])
})

it('reads one leading slash on a literal line as the repo root', async () => {
  expect(await resolveLines('/.envrc', '/.agent/')).toEqual(['.agent', '.envrc'])
  write('.git/hook.log')
  const throughParent = `/../${basename(repo)}/debug.log`
  expect(
    await resolveLines(
      '/.envrc',
      '//debug.log',
      throughParent,
      '/.git/hook.log',
      '/./.git/hook.log'
    )
  ).toEqual(['.envrc'])
})

it('copies the rest of a matched folder when a literal line names a file inside it', async () => {
  write('.agent/deep/one.json')
  write('.agent/deep/two.json')
  expect(await resolveLines('.agent/deep/one.json', '**/.agent*/')).toEqual([
    '.agent/deep/one.json',
    '.agent/deep/two.json',
    '.agent/settings.json'
  ])
})

it('never copies a folder that holds another worktree', async () => {
  git('worktree', 'add', '-q', join(repo, '.agent/worktrees/one'), '-b', 'one')
  write('.agent/worktrees/one/.envrc')
  expect(await resolveLines('.agent/**')).toEqual(['.agent/settings.json'])
  expect(await resolveLines('.agent*')).toEqual([])
  // Junctions need no privilege on Windows, and a copy would follow either kind of link.
  symlinkSync(join(repo, '.agent/worktrees/one'), join(repo, 'one.log'), 'junction')
  symlinkSync(join(repo, 'node_modules'), join(repo, 'dangling.log'), 'junction')
  expect(await resolveLines('.agent/settings.json', '.agent*')).toEqual(['.agent/settings.json'])
  expect(await resolveLines('*.log')).toEqual(['dangling.log', 'debug.log', 'keep-out.log'])
})

it('copies a literal folder without the worktrees inside it', async () => {
  git('worktree', 'add', '-q', join(repo, '.agent/worktrees/one'), '-b', 'one')
  write('.agent/worktrees/notes.txt')
  expect(await resolveLines('.envrc', '.agent/')).toEqual([
    '.agent/settings.json',
    '.agent/worktrees/notes.txt',
    '.envrc'
  ])
  expect(await resolveLines('.agent/worktrees/one')).toEqual([])
})

it('copies the ignored files inside a literal folder that Git does not ignore as a whole', async () => {
  // Wildcard matches come first, so the folder's contents cannot use up their copy budget.
  expect(await resolveLines('svc-a/', '**/generated-src/', '!.envrc')).toEqual([
    'svc-a/generated-src',
    'svc-b/generated-src',
    'svc-a/node_modules'
  ])

  write('.gitignore', 'secrets/*\n!secrets/.gitkeep\nconf/\n')
  write('secrets/.gitkeep')
  write('conf/forced.txt')
  git('add', '.gitignore', 'secrets/.gitkeep')
  git('commit', '-qm', 'keep tracked marker')
  git('add', '-f', 'conf/forced.txt')
  git('commit', '-qm', 'track forced file')
  write('secrets/token')
  write('conf/secret.txt')

  expect(await resolveLines('secrets/', 'conf/')).toEqual(['conf/secret.txt', 'secrets/token'])
})

it('copies the ignored files inside a literal folder whose name has pattern characters', async () => {
  write('[slug]/.gitkeep')
  write('!vault/.gitkeep')
  git('--literal-pathspecs', 'add', '[slug]/.gitkeep', '!vault/.gitkeep')
  write('.gitignore', '\\[slug\\]/*\n!\\[slug\\]/.gitkeep\n/!vault/token\n')
  git('add', '.gitignore')
  git('commit', '-qm', 'keep markers')
  write('[slug]/token')
  write('!vault/token')

  expect(await resolveLines('[slug]/', '/!vault/')).toEqual(['!vault/token', '[slug]/token'])
})

it('keeps excluded files out of a literal folder with a tracked subfolder', async () => {
  write('.gitignore', '.env*\n')
  write('apps/web/index.ts')
  git('add', '.gitignore', 'apps/web/index.ts')
  git('commit', '-qm', 'tracked subfolder')
  write('apps/.env')
  write('apps/web/.env')
  write('apps/web/.env.production')

  expect(await resolveLines('apps/')).toEqual([
    'apps/.env',
    'apps/web/.env',
    'apps/web/.env.production'
  ])
  expect(await resolveLines('apps/', '**/.env*', '!.env.production')).toEqual([
    '.envrc',
    'apps/.env',
    'apps/web/.env',
    'svc-a/.envrc',
    'svc-b/.envrc'
  ])
  expect(await resolveLines('apps/', '!.env.production')).toEqual(['apps/.env', 'apps/web/.env'])
})

it('keeps files in an excluded subfolder out of a literal folder', async () => {
  write('.gitignore', 'secrets/*\n!secrets/keep\n')
  write('secrets/keep')
  write('secrets/d/tracked.txt')
  git('add', '.gitignore', 'secrets/keep')
  git('add', '-f', 'secrets/d/tracked.txt')
  git('commit', '-qm', 'tracked secrets subfolder')
  write('secrets/top')
  write('secrets/d/k')

  expect(await resolveLines('secrets/')).toEqual(['secrets/d/k', 'secrets/top'])
  expect(await resolveLines('secrets/', '!/secrets/d/')).toEqual(['secrets/top'])
})

it('keeps excluded files inside an ignored subfolder of a literal folder', async () => {
  write('.gitignore', '.env*\ncache/\nnode_modules/\n')
  write('apps/keep.txt')
  git('add', '.gitignore', 'apps/keep.txt')
  git('commit', '-qm', 'tracked app')
  write('apps/.env')
  write('apps/cache/.env')
  write('apps/cache/.env.production')

  expect(await resolveLines('apps/')).toEqual(['apps/.env', 'apps/cache'])
  expect(await resolveLines('apps/', '!.env.production')).toEqual(['apps/.env', 'apps/cache/.env'])
  // Only an exclusion that names node_modules is worth searching it for.
  write('apps/node_modules/pkg/index.js')
  expect(await resolveLines('apps/')).toEqual(['apps/.env', 'apps/cache', 'apps/node_modules'])
  expect(await resolveLines('apps/', '!**/node_modules/**')).toEqual(['apps/.env', 'apps/cache'])
})

it('fills the limit after excluding checkout ancestors and descendants at path boundaries', async () => {
  const checkout = join(repo, '.agent', 'one')
  git('worktree', 'add', '-q', checkout, '--detach')
  write('.agent/one/inside.log')
  write('.agent/one-more/keep.log')
  symlinkSync(join(repo, '.agent'), join(repo, 'parent.log'), 'junction')
  symlinkSync(repo, join(repo, 'root.log'), 'junction')
  expect(
    await withoutLinkedWorktrees(
      repo,
      [
        '.agent',
        '.agent/one',
        '.agent/one/inside.log',
        '.agent/one-more/keep.log',
        'parent.log',
        'root.log',
        'svc-a/.envrc',
        'svc-b/.envrc'
      ],
      2
    )
  ).toEqual(['.agent/one-more/keep.log', 'svc-a/.envrc'])
})

it('shares and copies nothing out of .git, however a repo spells it', async () => {
  // macOS and Windows open `.GIT` as `.git`; Linux needs the folder made to offer anything.
  write('svc-a/.GIT/hooks/post-checkout')
  write('.gitignore', '.envrc\nhooks/\n')
  expect(await resolveLines('svc-a/.GIT/hooks', 'svc-a/.envrc')).toEqual(['svc-a/.envrc'])
  const checkout = join(repo, 'checkout')
  mkdirSync(checkout)
  expect(
    await copyWorktreeIncludedFiles(repo, checkout, ['svc-a/.GIT/hooks/post-checkout', '.envrc'])
  ).toEqual(['.envrc'])
  expect(existsSync(join(checkout, 'svc-a'))).toBe(false)
  expect(
    parseOrcaYaml('worktree:\n  sharedDirectories: [.GIT/hooks, svc-a/.Git, node_modules]\n')
      ?.worktree?.sharedDirectories
  ).toEqual(['node_modules'])
})

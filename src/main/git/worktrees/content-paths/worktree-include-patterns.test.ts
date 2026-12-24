import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { resolveWorktreeIncludePaths } from './worktree-include-file'
import { withoutLinkedWorktrees } from './worktree-include-patterns'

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
})

it('keeps literal lines anchored to the repo root when patterns are present', async () => {
  expect(await resolveLines('.envrc', '../*', '/etc/*', '*.log', '!debug.log')).toEqual([
    '.envrc',
    'keep-out.log'
  ])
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

// Git's refusal of paths below a Windows junction is unverified, and real symlinks need privilege there.
it.skipIf(process.platform === 'win32')(
  'keeps the other literal lines when one points below a symlinked folder',
  async () => {
    symlinkSync(join(repo, '.agent'), join(repo, 'link.log'))
    expect(await resolveLines('.envrc', 'link.log', '/link.log/settings.json')).toEqual([
      '.envrc',
      'link.log'
    ])
  }
)

it('copies the rest of a matched folder when a literal line names a file inside it', async () => {
  write('.agent/deep/one.json')
  write('.agent/deep/two.json')
  expect(await resolveLines('.agent/deep/one.json', '**/.agent*/')).toEqual([
    '.agent/deep/one.json',
    '.agent/deep/two.json',
    '.agent/settings.json'
  ])
})

it('still copies matches when an unnamed ignored folder has a bracket in its name', async () => {
  write('.gitignore', '.envrc\n[[]slug]/\nnode_modules/\n')
  write('[slug]/.envrc')
  expect(await resolveLines('**/.envrc')).toEqual(['.envrc', 'svc-a/.envrc', 'svc-b/.envrc'])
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

it('includes files inside gitignored subdirectories under a named parent', async () => {
  write('.gitignore', 'apps/web/\npackages/ui/\nnode_modules/\n')
  write('apps/web/.env')
  write('apps/web/node_modules/pkg/.env')
  write('packages/ui/.env')
  expect(await resolveLines('apps/*/.env')).toEqual(['apps/web/.env'])
  expect(await resolveLines('apps/**/.env')).toEqual(['apps/web/.env'])
  expect(await resolveLines('packages/*/.env')).toEqual(['packages/ui/.env'])
  write('.gitignore', '/config/\n')
  write('config/config/a.json')
  expect(await resolveLines('*/config/*.json')).toEqual(['config/config/a.json'])
})

it('still searches an ignored folder whose own name a pattern spells out', async () => {
  write('.gitignore', 'config/config/\npackages/config/\n')
  write('config/tracked')
  write('packages/tracked')
  git('add', 'config/tracked', 'packages/tracked')
  write('config/config/a.json')
  write('packages/config/.env')
  expect(await resolveLines('config/**', '!config/*/')).toEqual(['config/config/a.json'])
  expect(await resolveLines('config/*.json', '**/.env')).toEqual(['packages/config/.env'])
})

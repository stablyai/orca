import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync } from 'node:fs'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readWorktreeAtRiskLocalFiles } from './worktree-at-risk-local-files'

function git(args: string[], cwd: string): void {
  execFileSync('git', args, { cwd, stdio: 'pipe' })
}

describe('readWorktreeAtRiskLocalFiles (real git)', () => {
  let scratch = ''
  let mainPath = ''
  let worktreePath = ''

  beforeEach(async () => {
    scratch = realpathSync(mkdtempSync(join(tmpdir(), 'orca-at-risk-files-')))
    mainPath = join(scratch, 'main')
    worktreePath = join(scratch, 'feature')
    await mkdir(join(mainPath, 'src', 'App'), { recursive: true })
    await mkdir(join(mainPath, 'tools'))
    git(['init', '-q'], mainPath)
    git(['config', 'user.email', 'test@example.com'], mainPath)
    git(['config', 'user.name', 'Test User'], mainPath)
    await writeFile(join(mainPath, '.gitignore'), '[Bb]in/\n[Oo]bj/\nlocal/\n')
    await writeFile(join(mainPath, 'src', 'App', 'App.csproj'), '<Project />\n')
    await writeFile(join(mainPath, 'tools', 'README.md'), 'tools\n')
    git(['add', '.'], mainPath)
    git(['commit', '-qm', 'init'], mainPath)
    git(['worktree', 'add', '-q', '-b', 'feature', worktreePath], mainPath)
  })

  afterEach(async () => {
    await rm(scratch, { recursive: true, force: true })
  })

  async function writeWorktreeFile(relativePath: string): Promise<void> {
    const path = join(worktreePath, relativePath)
    await mkdir(join(path, '..'), { recursive: true })
    await writeFile(path, 'built\n')
  }

  it('counts .NET project bin/ and obj/ as regenerable, but not a bin/ without a project', async () => {
    await writeWorktreeFile('src/App/bin/Debug/App.dll')
    await writeWorktreeFile('src/App/obj/project.assets.json')
    await writeWorktreeFile('tools/bin/deploy.sh')
    // An ignored project the main checkout also has: only its own obj/ differs.
    await mkdir(join(mainPath, 'local', 'Tool'), { recursive: true })
    await writeFile(join(mainPath, 'local', 'Tool', 'Tool.fsproj'), 'built\n')
    await writeWorktreeFile('local/Tool/Tool.fsproj')
    await writeWorktreeFile('local/Tool/obj/Tool.fsproj.nuget.g.props')

    await expect(
      readWorktreeAtRiskLocalFiles({ worktreePath, mainCheckoutPath: mainPath })
    ).resolves.toEqual({
      count: 1,
      samplePaths: ['tools/bin/'],
      paths: ['tools/bin/'],
      complete: true
    })
    await expect(
      readWorktreeAtRiskLocalFiles({ worktreePath, mainCheckoutPath: null })
    ).resolves.toEqual({
      count: 2,
      samplePaths: ['local/', 'tools/bin/'],
      paths: ['local/', 'tools/bin/'],
      complete: true
    })
  })

  it('does not take a directory named like a project file as proof that bin/ or obj/ is output', async () => {
    await mkdir(join(worktreePath, 'tools', 'Tools.csproj'))
    await writeWorktreeFile('tools/bin/deploy.sh')
    await mkdir(join(worktreePath, 'local', 'Tool', 'Tool.csproj'), { recursive: true })
    await writeWorktreeFile('local/Tool/obj/notes.json')

    await expect(
      readWorktreeAtRiskLocalFiles({ worktreePath, mainCheckoutPath: mainPath })
    ).resolves.toEqual({
      count: 2,
      samplePaths: ['local/', 'tools/bin/'],
      paths: ['local/', 'tools/bin/'],
      complete: true
    })
  })

  it('names repositories kept in ignored folders, even folders named like build output', async () => {
    await writeFile(
      join(mainPath, '.git', 'info', 'exclude'),
      'vendor/\nnode_modules/\ntarget/\nscratch/\n'
    )
    for (const path of ['vendor/example.com/acme/parser', 'node_modules/patched', 'scratch/tool']) {
      await mkdir(join(worktreePath, path), { recursive: true })
      git(['init', '-q'], join(worktreePath, path))
      await writeWorktreeFile(`${path}/draft.txt`)
    }
    // A linked worktree of another repository has a .git file, not a folder.
    git(['worktree', 'add', '-q', '-b', 'other', join(worktreePath, 'target')], mainPath)
    await writeWorktreeFile('target/draft.txt')
    // A clean clone at a tag can be made again, and its own ignored files do not count.
    git(['tag', 'v1'], mainPath)
    git(
      ['clone', '-q', '--depth=1', '--branch=v1', `file://${mainPath}`, 'vendor/clean'],
      worktreePath
    )
    await writeWorktreeFile('vendor/clean/local/cache.txt')
    // So is one a tool pinned to a commit.
    const pinned = join(worktreePath, 'vendor', 'pinned')
    git(['init', '-q', pinned], scratch)
    git(['fetch', '-q', '--depth=1', `file://${mainPath}`, 'v1'], pinned)
    git(['checkout', '-q', 'FETCH_HEAD'], pinned)
    await writeWorktreeFile('node_modules/plain/index.js')
    await writeWorktreeFile('vendor/plain/index.js')

    const paths = [
      'target/',
      'node_modules/patched/',
      'scratch/tool/',
      'vendor/example.com/acme/parser/'
    ]
    await expect(
      readWorktreeAtRiskLocalFiles({ worktreePath, mainCheckoutPath: mainPath })
    ).resolves.toEqual({
      count: 5,
      samplePaths: paths.slice(0, 3),
      // The folder around a repository stays listed when its name is not a build folder's.
      paths: [...paths, 'scratch/'],
      repositories: paths,
      complete: true
    })
  })

  it('names tracked edits that git status hides, but not hidden files left unedited', async () => {
    for (const name of ['skipped.json', 'assumed é.json', 'same.json', 'absent.json']) {
      await writeFile(join(worktreePath, name), 'original\n')
    }
    git(['add', '.'], worktreePath)
    git(['commit', '-qm', 'config'], worktreePath)
    git(
      ['update-index', '--skip-worktree', 'skipped.json', 'same.json', 'absent.json'],
      worktreePath
    )
    git(['update-index', '--assume-unchanged', 'assumed é.json'], worktreePath)
    await writeWorktreeFile('skipped.json')
    await writeWorktreeFile('assumed é.json')
    await rm(join(worktreePath, 'absent.json'))
    // Sparse checkouts flag every excluded file, which must not crowd out the edits.
    const blob = execFileSync('git', ['hash-object', 'same.json'], {
      cwd: worktreePath,
      encoding: 'utf8'
    }).trim()
    const excluded = Array.from({ length: 600 }, (_, index) => `excluded/${index}`)
    execFileSync('git', ['update-index', '--index-info'], {
      cwd: worktreePath,
      input: excluded.map((path) => `100644 ${blob}\t${path}\n`).join('')
    })
    execFileSync('git', ['update-index', '--skip-worktree', '--stdin'], {
      cwd: worktreePath,
      input: excluded.join('\n')
    })

    await expect(
      readWorktreeAtRiskLocalFiles({ worktreePath, mainCheckoutPath: mainPath })
    ).resolves.toMatchObject({
      paths: ['assumed é.json', 'skipped.json'],
      complete: true,
      trackedEdits: true
    })
  })

  it('keeps the deletion warning when Git cannot list the autostash that removal would lose', async () => {
    const gitDir = execFileSync('git', ['rev-parse', '--absolute-git-dir'], {
      cwd: worktreePath,
      encoding: 'utf8'
    }).trim()
    // The worktree has a stash pointer, but its object is unavailable.
    await writeFile(join(gitDir, 'MERGE_AUTOSTASH'), `${'1'.repeat(40)}\n`)

    await expect(
      readWorktreeAtRiskLocalFiles({ worktreePath, mainCheckoutPath: mainPath })
    ).resolves.toMatchObject({ count: 0, complete: false, trackedEdits: true })
  })

  it('names edits a paused rebase set aside, which leave git status clean', async () => {
    const readme = join('tools', 'README.md')
    await writeFile(join(worktreePath, 'conflict.txt'), 'feature\n')
    git(['add', '.'], worktreePath)
    git(['commit', '-qm', 'feature'], worktreePath)
    await writeFile(join(mainPath, 'conflict.txt'), 'main\n')
    git(['add', '.'], mainPath)
    git(['commit', '-qm', 'main'], mainPath)
    const base = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: mainPath, encoding: 'utf8' })
    await writeFile(join(worktreePath, readme), 'unsaved\n')
    const stagedOnly = join(worktreePath, 'src', 'App', 'App.csproj')
    await writeFile(stagedOnly, 'staged\n')
    git(['add', '.'], worktreePath)
    await writeFile(stagedOnly, '<Project />\n')
    expect(() => git(['rebase', '--autostash', base.trim()], worktreePath)).toThrow()
    await writeFile(join(worktreePath, 'conflict.txt'), 'main\n')
    git(['add', '.'], worktreePath)

    await expect(
      readWorktreeAtRiskLocalFiles({ worktreePath, mainCheckoutPath: mainPath })
    ).resolves.toMatchObject({
      count: 2,
      paths: ['tools/README.md', 'src/App/App.csproj'],
      complete: true,
      trackedEdits: true
    })
  })
})

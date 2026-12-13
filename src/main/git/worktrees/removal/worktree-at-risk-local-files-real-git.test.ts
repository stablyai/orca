import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync } from 'node:fs'
import { mkdir, rm, symlink, writeFile } from 'node:fs/promises'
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

  it.skipIf(process.platform === 'win32')(
    'takes a symlink to a project file as proof, but not a symlink to a directory',
    async () => {
      await writeFile(join(scratch, 'Shared.csproj'), '<Project />\n')
      await mkdir(join(scratch, 'Folder.csproj'))
      await symlink(join(scratch, 'Shared.csproj'), join(worktreePath, 'tools', 'Tools.csproj'))
      await writeWorktreeFile('tools/bin/Tools.dll')
      await mkdir(join(worktreePath, 'local', 'Linked'), { recursive: true })
      await symlink(
        join(scratch, 'Shared.csproj'),
        join(worktreePath, 'local', 'Linked', 'L.csproj')
      )
      await writeWorktreeFile('local/Linked/obj/L.assets.json')
      await mkdir(join(worktreePath, 'local', 'Dir'), { recursive: true })
      await symlink(join(scratch, 'Folder.csproj'), join(worktreePath, 'local', 'Dir', 'D.csproj'))
      await writeWorktreeFile('local/Dir/obj/notes.json')

      await expect(
        readWorktreeAtRiskLocalFiles({ worktreePath, mainCheckoutPath: mainPath })
      ).resolves.toEqual({ count: 1, samplePaths: ['local/'], paths: ['local/'], complete: true })
      await rm(join(worktreePath, 'local', 'Dir'), { recursive: true })
      await expect(
        readWorktreeAtRiskLocalFiles({ worktreePath, mainCheckoutPath: mainPath })
      ).resolves.toEqual({ count: 0, samplePaths: [], paths: [], complete: true })
    }
  )
})

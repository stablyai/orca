import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { gitRepoRootFor } from './runtime-git-repo-path'

// Containment runs on real paths, so every case needs a real directory to resolve.

const roots: string[] = []

async function makeRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'orca-repo-path-'))
  roots.push(root)
  return root
}

/** A directory that is the top level of its own repository: a gitdir holding HEAD, objects and refs. */
async function makeRepoDir(dir: string): Promise<void> {
  await mkdir(join(dir, '.git', 'objects'), { recursive: true })
  await mkdir(join(dir, '.git', 'refs'), { recursive: true })
  await writeFile(join(dir, '.git', 'HEAD'), 'ref: refs/heads/main\n')
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('gitRepoRootFor', () => {
  it('TC-009-1 正常：相对路径拼到工作区根下', async () => {
    const root = await makeRoot()
    const nested = join(root, 'packages', 'cli')
    await makeRepoDir(nested)

    await expect(gitRepoRootFor(root, 'packages/cli')).resolves.toBe(await realpath(nested))
  })

  it('refuses an explicit workspace root when Git would discover its parent', async () => {
    const outer = await makeRoot()
    await makeRepoDir(outer)
    const folder = join(outer, 'folder')
    await mkdir(folder)
    await expect(gitRepoRootFor(folder, '.')).rejects.toThrow('invalid_repo_path')
  })

  it('rejects a workspace root redirected by core.worktree', async () => {
    const root = await makeRoot()
    const outside = await makeRoot()
    await makeRepoDir(root)
    await writeFile(
      join(root, '.git', 'config'),
      `[core]\n\trepositoryformatversion = 0\n\tworktree = ${outside.replaceAll('\\', '/')}\n`
    )
    await expect(gitRepoRootFor(root, '.')).rejects.toThrow('invalid_repo_path')
  })

  it('TC-009-14 异常：core.worktree 把工作树移出仓库目录时拒绝', async () => {
    const root = await makeRoot()
    const nested = join(root, 'sub')
    const outside = await makeRoot()
    await makeRepoDir(nested)
    // The layout checks pass, but Git would run every command against `outside` instead.
    // Git only reads a repository's config once it declares its format version.
    await writeFile(
      join(nested, '.git', 'config'),
      `[core]\n\trepositoryformatversion = 0\n\tworktree = ${outside.replaceAll('\\', '/')}\n`
    )

    await expect(gitRepoRootFor(root, 'sub')).rejects.toThrow('invalid_repo_path')
  })

  it('TC-009-2 边界：缺省与空串都读工作区自身；根尾斜杠被归一', async () => {
    const root = await makeRoot()
    const sub = join(root, 'sub')
    await makeRepoDir(sub)

    await expect(gitRepoRootFor(root, undefined)).resolves.toBe(root)
    await expect(gitRepoRootFor(root, '')).resolves.toBe(root)
    await expect(gitRepoRootFor(`${root}/`, 'sub')).resolves.toBe(await realpath(sub))
  })

  it('TC-009-3 异常：绝对路径、上跳与反斜杠一律拒绝', async () => {
    const root = await makeRoot()
    await expect(gitRepoRootFor(root, '/etc')).rejects.toThrow('invalid_repo_path')
    await expect(gitRepoRootFor(root, '../other')).rejects.toThrow('invalid_repo_path')
    await expect(gitRepoRootFor(root, 'a/../../b')).rejects.toThrow('invalid_repo_path')
    await expect(gitRepoRootFor(root, 'a\\b')).rejects.toThrow('invalid_repo_path')
  })

  it('TC-009-4 异常：同前缀的兄弟目录不算在区内', async () => {
    const root = await makeRoot()
    // A real repository beside the workspace: only the containment check, not a missing path, rejects it.
    const sibling = `${root}-2`
    roots.push(sibling)
    await makeRepoDir(sibling)

    await expect(gitRepoRootFor(root, `../${basename(sibling)}`)).rejects.toThrow(
      'invalid_repo_path'
    )
  })

  // Windows CI may lack the privilege to create symlinks, which fails the fixture before the check.
  it.skipIf(process.platform === 'win32')(
    'TC-009-5 异常：区内符号链接指向区外时拒绝（真实落点判定）',
    async () => {
      const root = await makeRoot()
      const outside = await makeRoot()
      // A real repository outside the workspace, so only the resolved containment check rejects it.
      await makeRepoDir(outside)
      await symlink(outside, join(root, 'vendor-link'))

      await expect(gitRepoRootFor(root, 'vendor-link')).rejects.toThrow('invalid_repo_path')
    }
  )

  it('TC-009-10 异常：空 .git 目录不是仓库根，拒绝而不是回落外层仓库', async () => {
    const root = await makeRoot()
    const hollow = join(root, 'hollow')
    // A `.git` directory without HEAD: Git treats it as no repository and walks up.
    await mkdir(join(hollow, '.git'), { recursive: true })

    await expect(gitRepoRootFor(root, 'hollow')).rejects.toThrow('invalid_repo_path')
  })

  it.skipIf(process.platform === 'win32')(
    'TC-009-6 正常：区内符号链接指向区内时通过，并返回真实目录',
    async () => {
      const root = await makeRoot()
      const target = join(root, 'packages', 'app')
      await makeRepoDir(target)
      await symlink(target, join(root, 'app-link'))

      await expect(gitRepoRootFor(root, 'app-link')).resolves.toBe(await realpath(target))
    }
  )

  it('TC-009-7 异常：不存在的仓库路径拒绝，不静默放行', async () => {
    const root = await makeRoot()
    await expect(gitRepoRootFor(root, 'missing')).rejects.toThrow('invalid_repo_path')
  })

  it('TC-009-8 异常：工作区内的普通子目录不是仓库根，拒绝而不是回落到外层仓库', async () => {
    const root = await makeRoot()
    await mkdir(join(root, 'plain', 'sub'), { recursive: true })

    // Git run there would walk up to the enclosing repository and report that repository's view.
    await expect(gitRepoRootFor(root, 'plain')).rejects.toThrow('invalid_repo_path')
    await expect(gitRepoRootFor(root, 'plain/sub')).rejects.toThrow('invalid_repo_path')
  })

  it('TC-009-11 异常：只有 HEAD 的 .git 目录不是仓库根，拒绝而不回落到外层仓库', async () => {
    const root = await makeRoot()
    await makeRepoDir(root)
    const handMade = join(root, 'hand-made')
    await mkdir(join(handMade, '.git'), { recursive: true })
    // HEAD alone is what an enclosing repository's subdirectory can fake; Git wants objects and refs too.
    await writeFile(join(handMade, '.git', 'HEAD'), 'ref: refs/heads/main\n')

    await expect(gitRepoRootFor(root, 'hand-made')).rejects.toThrow('invalid_repo_path')
  })

  it('TC-009-9 正常：带 .git 文件的链接工作树目录算仓库根', async () => {
    const root = await makeRoot()
    const linked = join(root, 'linked')
    await mkdir(linked, { recursive: true })
    // A linked worktree keeps HEAD in its own gitdir and objects/refs in the common directory.
    const commonGitDir = join(root, 'main-checkout', '.git')
    await mkdir(join(commonGitDir, 'objects'), { recursive: true })
    await mkdir(join(commonGitDir, 'refs'), { recursive: true })
    const linkedGitDir = join(commonGitDir, 'worktrees', 'linked')
    await mkdir(linkedGitDir, { recursive: true })
    await writeFile(join(linkedGitDir, 'HEAD'), 'ref: refs/heads/main\n')
    await writeFile(join(linkedGitDir, 'commondir'), '../..\n')
    await writeFile(join(linked, '.git'), `gitdir: ${linkedGitDir}\n`)

    await expect(gitRepoRootFor(root, 'linked')).resolves.toBe(await realpath(linked))
  })
})

describe('gitRepoRootFor repository marker', () => {
  it('TC-009-12 异常：HEAD 内容不是符号引用或提交号时不认作仓库', async () => {
    const root = await makeRoot()
    await makeRepoDir(root)
    const fake = join(root, 'fake')
    await mkdir(join(fake, '.git', 'objects'), { recursive: true })
    await mkdir(join(fake, '.git', 'refs'), { recursive: true })
    // Git's is_git_directory rejects this marker and would walk up to the enclosing repository.
    await writeFile(join(fake, '.git', 'HEAD'), 'garbage\n')

    await expect(gitRepoRootFor(root, 'fake')).rejects.toThrow('invalid_repo_path')
  })

  it('TC-009-13 正常：detached HEAD 是提交号时仍认作仓库根', async () => {
    const root = await makeRoot()
    const detached = join(root, 'detached')
    await mkdir(join(detached, '.git', 'objects'), { recursive: true })
    await mkdir(join(detached, '.git', 'refs'), { recursive: true })
    await writeFile(join(detached, '.git', 'HEAD'), `${'a'.repeat(40)}\n`)

    await expect(gitRepoRootFor(root, 'detached')).resolves.toBe(await realpath(detached))
  })
})

describe('gitRepoRootFor pointer text', () => {
  it('accepts a separate git dir whose pathname ends in spaces', async () => {
    const root = await makeRoot()
    const repo = join(root, 'repo')
    await mkdir(repo, { recursive: true })
    const spacedGitDir = join(root, 'metadata  ')
    await mkdir(join(spacedGitDir, 'objects'), { recursive: true })
    await mkdir(join(spacedGitDir, 'refs'), { recursive: true })
    await writeFile(join(spacedGitDir, 'HEAD'), 'ref: refs/heads/main\n')
    await writeFile(join(repo, '.git'), `gitdir: ${spacedGitDir}\n`)

    await expect(gitRepoRootFor(root, 'repo')).resolves.toBe(await realpath(repo))
  })
})

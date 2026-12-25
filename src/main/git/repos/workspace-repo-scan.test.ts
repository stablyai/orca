import { mkdir, mkdtemp, symlink, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { scanWorkspaceRepos, WORKSPACE_REPO_MAX_DEPTH } from './workspace-repo-scan'

const roots: string[] = []

/** A temporary workspace root; every test removes what it made. */
async function makeRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'orca-repo-scan-'))
  roots.push(root)
  return root
}

/** A directory that is a Git work directory, by the `.git` directory alone. */
async function makeRepo(dir: string, branch = 'main', sha = 'a'.repeat(40)): Promise<void> {
  await mkdir(join(dir, '.git', 'refs', 'heads'), { recursive: true })
  await writeFile(join(dir, '.git', 'HEAD'), `ref: refs/heads/${branch}\n`)
  await writeFile(join(dir, '.git', 'refs', 'heads', branch), `${sha}\n`)
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('scanWorkspaceRepos', () => {
  it('TC-005-1 正常：根仓与两层嵌套仓都返回，路径为相对路径', async () => {
    const root = await makeRoot()
    await makeRepo(root, 'main', 'b'.repeat(40))
    await makeRepo(join(root, 'packages', 'app'), 'feature', 'c'.repeat(40))
    await makeRepo(join(root, 'tools', 'cli', 'deep'), 'dev', 'd'.repeat(40))

    const repos = await scanWorkspaceRepos(root)

    expect(repos.map((repo) => repo.relPath).sort()).toEqual(['', 'packages/app', 'tools/cli/deep'])
    const nested = repos.find((repo) => repo.relPath === 'packages/app')
    expect(nested).toMatchObject({ name: 'app', branch: 'feature', head: 'c'.repeat(40) })
  })

  it('TC-005-2 边界：超过深度上限、隐藏目录与 node_modules 都不进入', async () => {
    const root = await makeRoot()
    const tooDeep = join(root, ...Array.from({ length: WORKSPACE_REPO_MAX_DEPTH + 1 }, () => 'd'))
    await makeRepo(tooDeep)
    await makeRepo(join(root, '.hidden', 'repo'))
    await makeRepo(join(root, 'node_modules', 'repo'))

    expect(await scanWorkspaceRepos(root)).toEqual([])
  })

  it('TC-005-3 边界：仓库内部再嵌套的仓库（vendored / submodule）同样返回', async () => {
    const root = await makeRoot()
    await makeRepo(root)
    await makeRepo(join(root, 'vendored'))

    const repos = await scanWorkspaceRepos(root)

    expect(repos.map((repo) => repo.relPath).sort()).toEqual(['', 'vendored'])
  })

  it('TC-005-4 异常：工作区根不存在时报错，不返回空列表', async () => {
    await expect(scanWorkspaceRepos(join(tmpdir(), 'orca-missing-root-xyz'))).rejects.toThrow()
  })

  it('TC-005-5 正常：detached HEAD 时 branch 为 null、head 为提交号', async () => {
    const root = await makeRoot()
    await mkdir(join(root, '.git'), { recursive: true })
    await writeFile(join(root, '.git', 'HEAD'), `${'e'.repeat(40)}\n`)

    const [repo] = await scanWorkspaceRepos(root)

    expect(repo).toMatchObject({ relPath: '', branch: null, head: 'e'.repeat(40) })
  })

  it.skipIf(process.platform === 'win32')(
    'preserves trailing spaces in metadata paths',
    async () => {
      const root = await makeRoot()
      const gitDir = join(root, '.metadata ')
      const common = join(root, '.common ')
      await mkdir(gitDir)
      await mkdir(join(common, 'refs', 'heads'), { recursive: true })
      await writeFile(join(root, '.git'), 'gitdir: .metadata \n')
      await writeFile(join(gitDir, 'HEAD'), 'ref: refs/heads/topic\n')
      await writeFile(join(gitDir, 'commondir'), '../.common \n')
      await writeFile(join(common, 'refs', 'heads', 'topic'), 'b'.repeat(40))
      expect(await scanWorkspaceRepos(root)).toMatchObject([
        { branch: 'topic', head: 'b'.repeat(40) }
      ])
    }
  )

  it('TC-005-6 正常：链接工作树经 commondir 读到分支头，head 不为 null', async () => {
    const root = await makeRoot()
    const common = join(root, 'main-checkout', '.git')
    await makeRepo(join(root, 'main-checkout'), 'main', 'f'.repeat(40))
    // A linked worktree keeps HEAD in its own gitdir and the refs in the common one.
    const worktreeGitDir = join(common, 'worktrees', 'linked')
    await mkdir(worktreeGitDir, { recursive: true })
    await writeFile(join(worktreeGitDir, 'HEAD'), 'ref: refs/heads/feature\n')
    await writeFile(join(worktreeGitDir, 'commondir'), '../..\n')
    await mkdir(join(root, 'linked'), { recursive: true })
    await writeFile(join(root, 'linked', '.git'), `gitdir: ${worktreeGitDir}\n`)
    await writeFile(join(common, 'refs', 'heads', 'feature'), `${'a'.repeat(40)}\n`)

    const linked = (await scanWorkspaceRepos(root)).find((repo) => repo.relPath === 'linked')

    expect(linked).toMatchObject({ branch: 'feature', head: 'a'.repeat(40) })
  })

  it.skipIf(process.platform === 'win32')(
    'TC-005-7 边界：单个仓库元数据读不了时只丢它自己的分支头，其余仓库照常返回',
    async () => {
      const root = await makeRoot()
      await makeRepo(join(root, 'readable'), 'main', 'b'.repeat(40))
      const broken = join(root, 'broken')
      await mkdir(broken, { recursive: true })
      // A `.git` file that exists but cannot be read: `stat` says file, `readFile` says EACCES.
      await writeFile(join(broken, '.git'), `gitdir: ${join(broken, 'nowhere')}\n`, { mode: 0o000 })

      const repos = await scanWorkspaceRepos(root)

      expect(repos.map((repo) => repo.relPath).sort()).toEqual(['broken', 'readable'])
      expect(repos.find((repo) => repo.relPath === 'broken')).toMatchObject({
        branch: null,
        head: null
      })
    }
  )

  it('TC-005-8 正常：根仓库的名字取目录名而不是整条路径', async () => {
    const root = await makeRoot()
    await makeRepo(root, 'main', 'b'.repeat(40))

    const [rootRepo] = await scanWorkspaceRepos(root)

    expect(rootRepo?.name).toBe(root.split(/[/\\]/).pop())
  })

  it('TC-005-9 异常：HEAD 的 ref 上跳出 refs 目录时 head 为 null，不读目录外文件', async () => {
    const root = await makeRoot()
    const repoDir = join(root, 'repo')
    await mkdir(join(repoDir, '.git', 'refs', 'heads'), { recursive: true })
    // `refs/heads/../../leak` stays inside the gitdir but leaves refs/; its target must not be read.
    await writeFile(join(repoDir, '.git', 'HEAD'), 'ref: refs/heads/../../leak\n')
    await writeFile(join(repoDir, '.git', 'leak'), `${'f'.repeat(40)}\n`)

    const [repo] = await scanWorkspaceRepos(root)

    expect(repo).toMatchObject({ relPath: 'repo', branch: null, head: null })
  })

  it.skipIf(process.platform === 'win32')(
    'TC-005-11 正常：工作区根是指向仓库目录的符号链接时仍扫描到该仓库',
    async () => {
      const parent = await makeRoot()
      const realRoot = join(parent, 'real-repo')
      await makeRepo(realRoot, 'main', 'b'.repeat(40))
      const link = join(parent, 'workspace-link')
      await symlink(realRoot, link, 'dir')

      const repos = await scanWorkspaceRepos(link)

      expect(repos).toEqual([
        { relPath: '', name: 'real-repo', branch: 'main', head: 'b'.repeat(40) }
      ])
    }
  )

  it('TC-005-10 正常：结果按 relPath 排序，不随 readdir 顺序抖动', async () => {
    const root = await makeRoot()
    for (const name of ['m', 'a', 'z', 'b', 'y']) {
      await makeRepo(join(root, name))
    }

    const repos = await scanWorkspaceRepos(root)

    expect(repos.map((repo) => repo.relPath)).toEqual(['a', 'b', 'm', 'y', 'z'])
  })

  it('TC-005-12 边界：reftable 仓库的 HEAD 兼容标记不被当作分支', async () => {
    const root = await makeRoot()
    await mkdir(join(root, '.git', 'reftable'), { recursive: true })
    // Git writes this stand-in HEAD into reftable repositories for older clients; it names no branch.
    await writeFile(join(root, '.git', 'HEAD'), 'ref: refs/heads/.invalid\n')

    const [repo] = await scanWorkspaceRepos(root)

    expect(repo).toMatchObject({ relPath: '', branch: null, head: null })
  })

  it('TC-005-13 正常：符号引用链解析到最终提交号，而不是把 ref 行当 head', async () => {
    const root = await makeRoot()
    await makeRepo(root, 'main', 'a'.repeat(40))
    await writeFile(join(root, '.git', 'refs', 'heads', 'alias'), 'ref: refs/heads/main\n')
    await writeFile(join(root, '.git', 'HEAD'), 'ref: refs/heads/alias\n')

    const [repo] = await scanWorkspaceRepos(root)

    expect(repo).toMatchObject({ branch: 'alias', head: 'a'.repeat(40) })
  })

  it('TC-005-14 异常：自引用的符号引用不成环，head 为 null', async () => {
    const root = await makeRoot()
    await mkdir(join(root, '.git', 'refs', 'heads'), { recursive: true })
    await writeFile(join(root, '.git', 'HEAD'), 'ref: refs/heads/loop\n')
    await writeFile(join(root, '.git', 'refs', 'heads', 'loop'), 'ref: refs/heads/loop\n')

    const [repo] = await scanWorkspaceRepos(root)

    expect(repo).toMatchObject({ relPath: '', branch: 'loop', head: null })
  })

  it.skipIf(process.platform === 'win32')(
    'TC-005-15 边界：目录经符号链接指向工作区外时跳过，不扫描外部仓库',
    async () => {
      const parent = await makeRoot()
      const root = join(parent, 'workspace')
      await mkdir(root, { recursive: true })
      const outside = join(parent, 'outside')
      await makeRepo(join(outside, 'nested'))
      await symlink(outside, join(root, 'evil'), 'dir')

      const repos = await scanWorkspaceRepos(root)

      expect(repos.map((repo) => repo.relPath)).toEqual([])
    }
  )
})

describe('scanWorkspaceRepos metadata hardening', () => {
  // Windows needs Developer Mode or the symlink privilege to create the link this case needs.
  it.skipIf(process.platform === 'win32')(
    'TC-005-15 异常：refs 文件是符号链接时只认提交号形状的值，外部文件内容不外泄',
    async () => {
      const root = await makeRoot()
      const repoDir = join(root, 'repo')
      await mkdir(join(repoDir, '.git', 'refs', 'heads'), { recursive: true })
      await writeFile(join(repoDir, '.git', 'HEAD'), 'ref: refs/heads/leak\n')
      const outside = join(root, 'secret.txt')
      await writeFile(outside, 'secret-token\n')
      await symlink(outside, join(repoDir, '.git', 'refs', 'heads', 'leak'))

      const [repo] = await scanWorkspaceRepos(root)

      expect(repo).toMatchObject({ relPath: 'repo', branch: 'leak', head: null })
    }
  )

  it('TC-005-17 边界：HEAD 不是普通文件时不读取，扫描不会卡住', async () => {
    const root = await makeRoot()
    await mkdir(join(root, '.git', 'HEAD'), { recursive: true })

    const [repo] = await scanWorkspaceRepos(root)

    expect(repo).toMatchObject({ branch: null, head: null })
  })

  it('TC-005-16 异常：detached HEAD 不是提交号时 head 为 null', async () => {
    const root = await makeRoot()
    await mkdir(join(root, '.git'), { recursive: true })
    await writeFile(join(root, '.git', 'HEAD'), 'garbage\n')

    const [repo] = await scanWorkspaceRepos(root)

    expect(repo).toMatchObject({ relPath: '', branch: null, head: null })
  })
})

describe('scanWorkspaceRepos .git links', () => {
  it.skipIf(process.platform === 'win32')(
    'TC-005-17 异常：.git 是符号链接时不算工作目录，链接目标的 refs 不外泄',
    async () => {
      const root = await makeRoot()
      const elsewhere = await makeRoot()
      await makeRepo(elsewhere, 'main', 'f'.repeat(40))
      const repoDir = join(root, 'repo')
      await mkdir(repoDir, { recursive: true })
      await symlink(join(elsewhere, '.git'), join(repoDir, '.git'), 'dir')

      const repos = await scanWorkspaceRepos(root)

      expect(repos).toEqual([])
    }
  )
})

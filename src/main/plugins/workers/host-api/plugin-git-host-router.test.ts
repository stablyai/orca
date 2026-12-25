import { describe, expect, it, vi } from 'vitest'
import {
  callGitOnWorkspace,
  isWorkspaceRelativeRepo,
  parseWorktreeIdentityKey,
  resolveWorkspaceAddress,
  type PluginGitHostDeps
} from './plugin-git-host-router'
import { PluginHostCallError } from './plugin-host-call-scope'
import { GIT_REPO_SCOPED_WRITES_RUNTIME_CAPABILITY } from '../../../../shared/source-control/runtime/source-control-runtime-capabilities'

/** A deps set that records where each call went, so a test can prove nothing else was called. */
function fakeDeps(
  options: {
    pairedWorktreeId?: string | null
    shownWorktreeId?: string | null
    /** Capabilities a paired server reports from `status.get`; absent advertises none. */
    pairedCapabilities?: readonly string[]
  } = {}
): PluginGitHostDeps & {
  local: ReturnType<typeof vi.fn>
  forwarded: ReturnType<typeof vi.fn>
} {
  const local = vi.fn(async (method: string) =>
    method === 'worktree.show'
      ? { worktree: { id: options.shownWorktreeId ?? 'repo-local::/Users/dev/app' } }
      : { ok: 'local' }
  )
  // The capability probe is a status read; every other forwarded method is the call under test.
  const forwarded = vi.fn(async (_environmentId: string, method: string) =>
    method === 'status.get'
      ? { capabilities: options.pairedCapabilities ?? [] }
      : { ok: 'forwarded' }
  )
  return {
    local,
    forwarded,
    callLocal: local,
    resolvePairedWorktreeId: async () =>
      options.pairedWorktreeId
        ? { worktreeId: options.pairedWorktreeId, pairingRevision: 3 }
        : null,
    callRuntimeEnvironment: forwarded
  }
}

describe('parseWorktreeIdentityKey', () => {
  it('TC-001-1 正常：wt2 键解出执行主机与实例号', () => {
    expect(parseWorktreeIdentityKey('wt2:runtime%3Ac3389f78:3ca3bd28')).toEqual({
      executionHostId: 'runtime:c3389f78',
      instanceId: '3ca3bd28'
    })
  })

  it('TC-001-2 边界：非 wt2 键与残缺键一律为 null', () => {
    expect(parseWorktreeIdentityKey('wt2:local')).toBeNull()
    expect(parseWorktreeIdentityKey('wt1:local:x')).toBeNull()
    expect(parseWorktreeIdentityKey('wt2::x')).toBeNull()
  })
})

describe('resolveWorkspaceAddress', () => {
  it('TC-001-5 正常：本机 identity 走本进程，选择器原样保留', async () => {
    const address = await resolveWorkspaceAddress(fakeDeps(), 'identity:wt2:local:inst-1')
    expect(address).toEqual({ kind: 'local', selector: 'identity:wt2:local:inst-1' })
  })

  it('TC-001-6 正常：配对 identity 转为服务端本地实例，保留路径和配对修订供复核', async () => {
    const deps = fakeDeps({ pairedWorktreeId: 'repo::/home/dev/app' })
    expect(await resolveWorkspaceAddress(deps, 'identity:wt2:runtime%3Aenv-1:inst-9')).toEqual({
      kind: 'runtime',
      environmentId: 'env-1',
      selector: 'identity:wt2:local:inst-9',
      worktreeId: 'repo::/home/dev/app',
      pairingRevision: 3
    })
  })

  it('TC-001-7 边界：裸 worktree id 按本机 id 选择器处理', async () => {
    expect(await resolveWorkspaceAddress(fakeDeps(), 'repo::/Users/dev/app')).toEqual({
      kind: 'local',
      selector: 'id:repo::/Users/dev/app'
    })
  })

  it('TC-001-8 异常：SSH 主机明确拒绝，不回落本机', async () => {
    await expect(
      resolveWorkspaceAddress(fakeDeps(), 'identity:wt2:ssh%3Atarget-1:inst')
    ).rejects.toThrow(PluginHostCallError)
  })

  it('TC-001-9 异常：配对行缺失时拒绝，不猜路径', async () => {
    const deps = fakeDeps({ pairedWorktreeId: null })
    await expect(
      resolveWorkspaceAddress(deps, 'identity:wt2:runtime%3Aenv-1:inst-9')
    ).rejects.toThrow(PluginHostCallError)
  })

  it('TC-001-10 正常：folder 工作区按自己的行寻址', async () => {
    expect(await resolveWorkspaceAddress(fakeDeps(), 'folder:abc')).toEqual({
      kind: 'local',
      selector: 'id:folder:abc'
    })
  })
})

describe('callGitOnWorkspace', () => {
  it('TC-001-11 正常：插件显式选择根仓时仍须校验仓库归属', async () => {
    const deps = fakeDeps()
    await callGitOnWorkspace(deps, {
      workspaceId: 'repo-local::/Users/dev/app',
      repo: '',
      method: 'git.history',
      params: { limit: 50 }
    })
    expect(deps.local).toHaveBeenCalledWith(
      'git.history',
      { worktree: 'id:repo-local::/Users/dev/app', repoPath: '.', limit: 50 },
      undefined
    )
  })

  it('keeps repository discovery independent of any repository selector', async () => {
    const deps = fakeDeps()
    await callGitOnWorkspace(deps, {
      workspaceId: 'folder:project',
      repo: '',
      method: 'worktree.scanGitRepos'
    })
    expect(deps.local).toHaveBeenCalledWith(
      'worktree.scanGitRepos',
      { worktree: 'id:folder:project' },
      undefined
    )
  })

  it('TC-001-12 正常：子仓把相对路径作为 repoPath 传给运行时，不改写选择器', async () => {
    const deps = fakeDeps()
    await callGitOnWorkspace(deps, {
      workspaceId: 'repo-local::/Users/dev/app',
      repo: 'packages/cli',
      method: 'git.refs',
      params: {}
    })
    expect(deps.local).toHaveBeenCalledWith(
      'git.refs',
      { worktree: 'id:repo-local::/Users/dev/app', repoPath: 'packages/cli' },
      undefined
    )
  })

  it('TC-001-13 正常：identity 选择器原样交给运行时，由运行时解析成工作区', async () => {
    const deps = fakeDeps()
    await callGitOnWorkspace(deps, {
      workspaceId: 'identity:wt2:local:inst-1',
      repo: 'nested',
      method: 'git.status',
      params: {}
    })
    expect(deps.local).toHaveBeenCalledWith(
      'git.status',
      { worktree: 'identity:wt2:local:inst-1', repoPath: 'nested' },
      undefined
    )
  })

  it.each(['git.history', 'git.status', 'git.diff'])(
    '拒绝向不支持嵌套仓库的旧服务转发 %s',
    async (method) => {
      const deps = fakeDeps({ pairedWorktreeId: 'repo::/home/dev/app' })
      await expect(
        callGitOnWorkspace(deps, {
          workspaceId: 'identity:wt2:runtime%3Aenv-1:inst-9',
          repo: 'sub',
          method
        })
      ).rejects.toMatchObject({ code: 'action_failed' })
      expect(deps.forwarded).toHaveBeenCalledTimes(1)
      expect(deps.forwarded).toHaveBeenCalledWith('env-1', 'status.get', {}, undefined, 3)
      expect(deps.local).not.toHaveBeenCalled()
    }
  )

  it('同一路径再次使用时，提交选择器仍锁定原工作树实例', async () => {
    const deps = fakeDeps({ pairedWorktreeId: 'repo::/home/dev/app' })
    await callGitOnWorkspace(deps, {
      workspaceId: 'identity:wt2:runtime%3Aenv-1:original%3Ainstance',
      repo: '',
      method: 'git.commit',
      params: { message: 'fix: x' }
    })
    expect(deps.forwarded).toHaveBeenCalledWith(
      'env-1',
      'git.commit',
      { worktree: 'identity:wt2:local:original%3Ainstance', repoPath: '.', message: 'fix: x' },
      undefined,
      3,
      undefined
    )
    expect(deps.local).not.toHaveBeenCalled()
  })

  it('TC-001-14 正常：配对工作区转发时同样带 repoPath，并原样带上配对修订', async () => {
    const deps = fakeDeps({
      pairedWorktreeId: 'repo::/home/dev/app',
      pairedCapabilities: [GIT_REPO_SCOPED_WRITES_RUNTIME_CAPABILITY]
    })
    await callGitOnWorkspace(deps, {
      workspaceId: 'identity:wt2:runtime%3Aenv-1:inst-9',
      repo: 'sub',
      method: 'git.history',
      params: { limit: 10 }
    })
    expect(deps.forwarded).toHaveBeenCalledWith(
      'env-1',
      'git.history',
      { worktree: 'identity:wt2:local:inst-9', repoPath: 'sub', limit: 10 },
      undefined,
      3,
      undefined
    )
    expect(deps.local).not.toHaveBeenCalled()
  })

  it('TC-017-3 正常：插件身份只随转发调用带走，本机调用不受影响', async () => {
    const deps = fakeDeps({ pairedWorktreeId: 'repo::/home/dev/app' })
    const plugin = { key: 'acme.git', name: 'Acme Git' }
    await callGitOnWorkspace(deps, {
      workspaceId: 'identity:wt2:runtime%3Aenv-1:inst-9',
      repo: '',
      method: 'git.fetch',
      plugin
    })
    expect(deps.forwarded).toHaveBeenCalledWith(
      'env-1',
      'git.fetch',
      { worktree: 'identity:wt2:local:inst-9' },
      undefined,
      3,
      plugin
    )

    await callGitOnWorkspace(deps, {
      workspaceId: 'repo::/Users/dev/app',
      repo: '',
      method: 'git.fetch',
      plugin
    })
    expect(deps.local).toHaveBeenCalledWith(
      'git.fetch',
      { worktree: 'id:repo::/Users/dev/app' },
      undefined
    )
    expect(deps.local).toHaveBeenCalledTimes(1)
  })

  it('TC-001-19 边界：解析结构没有配对修订时地址与转发都不带', async () => {
    const deps = fakeDeps({ pairedWorktreeId: 'repo::/home/dev/app' })
    deps.resolvePairedWorktreeId = async () => ({ worktreeId: 'repo::/home/dev/app' })

    const address = await resolveWorkspaceAddress(deps, 'identity:wt2:runtime%3Aenv-1:inst-9')
    expect(address).not.toHaveProperty('pairingRevision')
    await callGitOnWorkspace(deps, {
      workspaceId: 'identity:wt2:runtime%3Aenv-1:inst-9',
      repo: '',
      method: 'git.history',
      params: {}
    })
    expect(deps.forwarded).toHaveBeenCalledWith(
      'env-1',
      'git.history',
      { worktree: 'identity:wt2:local:inst-9', repoPath: '.' },
      undefined,
      undefined,
      undefined
    )
  })

  it('TC-001-20 正常：配对服务器声明 repo 级批量写后，带 repo 的写被转发', async () => {
    const deps = fakeDeps({
      pairedWorktreeId: 'repo::/home/dev/app',
      pairedCapabilities: [GIT_REPO_SCOPED_WRITES_RUNTIME_CAPABILITY]
    })
    await callGitOnWorkspace(deps, {
      workspaceId: 'identity:wt2:runtime%3Aenv-1:inst-9',
      repo: 'sub',
      method: 'git.bulkStage',
      params: { filePaths: ['a.txt'] }
    })
    expect(deps.forwarded).toHaveBeenCalledWith(
      'env-1',
      'git.bulkStage',
      { worktree: 'identity:wt2:local:inst-9', repoPath: 'sub', filePaths: ['a.txt'] },
      undefined,
      3,
      undefined
    )
  })

  it('TC-001-21 异常：配对服务器未声明该能力时，带 repo 的写被拒绝且不转发', async () => {
    const deps = fakeDeps({ pairedWorktreeId: 'repo::/home/dev/app' })
    await expect(
      callGitOnWorkspace(deps, {
        workspaceId: 'identity:wt2:runtime%3Aenv-1:inst-9',
        repo: 'sub',
        method: 'git.bulkStage',
        params: { filePaths: ['a.txt'] }
      })
    ).rejects.toBeInstanceOf(PluginHostCallError)
    // Only the capability probe ran; the write itself never reached the server.
    expect(deps.forwarded).toHaveBeenCalledTimes(1)
    expect(deps.forwarded).toHaveBeenCalledWith('env-1', 'status.get', {}, undefined, 3)
  })

  it('TC-001-22 正常：本机工作区与根仓写都不做能力探测', async () => {
    const local = fakeDeps()
    await callGitOnWorkspace(local, {
      workspaceId: 'repo::/Users/dev/app',
      repo: 'packages/cli',
      method: 'git.bulkStage',
      params: { filePaths: ['a.txt'] }
    })
    // A local workspace proves nothing to a server: neither probe nor forward ran.
    expect(local.forwarded).not.toHaveBeenCalled()
    const paired = fakeDeps({ pairedWorktreeId: 'repo::/home/dev/app' })
    await callGitOnWorkspace(paired, {
      workspaceId: 'identity:wt2:runtime%3Aenv-1:inst-9',
      repo: '',
      method: 'git.bulkStage',
      params: { filePaths: ['a.txt'] }
    })
    expect(paired.forwarded).toHaveBeenCalledTimes(1)
    expect(paired.forwarded).toHaveBeenCalledWith(
      'env-1',
      'git.bulkStage',
      { worktree: 'identity:wt2:local:inst-9', repoPath: '.', filePaths: ['a.txt'] },
      undefined,
      3,
      undefined
    )
  })

  it('TC-001-23 正常：folder 工作区里按 repo 寻址的调用被放行', async () => {
    const deps = fakeDeps()
    await callGitOnWorkspace(deps, {
      workspaceId: 'folder:abc',
      repo: 'sub',
      method: 'git.status',
      params: {}
    })
    expect(deps.local).toHaveBeenCalledWith(
      'git.status',
      { worktree: 'id:folder:abc', repoPath: 'sub' },
      undefined
    )
  })

  it('TC-001-24 正常：folder 工作区的根仓按空 repo 寻址', async () => {
    const deps = fakeDeps()
    await callGitOnWorkspace(deps, {
      workspaceId: 'folder:abc',
      repo: '',
      method: 'git.status',
      params: {}
    })
    expect(deps.local).toHaveBeenCalledWith(
      'git.status',
      { worktree: 'id:folder:abc', repoPath: '.' },
      undefined
    )
  })

  it('TC-001-25 异常：能力探测期间配对行换到别的检出时拒绝写入', async () => {
    let resolved = 0
    const forwarded = vi.fn(async (_environmentId: string, method: string) =>
      method === 'status.get'
        ? { capabilities: [GIT_REPO_SCOPED_WRITES_RUNTIME_CAPABILITY] }
        : { ok: 'forwarded' }
    )
    const deps: PluginGitHostDeps = {
      callLocal: vi.fn(async () => ({ ok: 'local' })),
      resolvePairedWorktreeId: async () => ({
        // The first read builds the selector; the re-read after the probe sees a replacement row.
        worktreeId: resolved++ === 0 ? 'repo::/home/dev/app' : 'repo::/home/dev/app-replaced',
        pairingRevision: 3
      }),
      callRuntimeEnvironment: forwarded
    }
    await expect(
      callGitOnWorkspace(deps, {
        workspaceId: 'identity:wt2:runtime%3Aenv-1:inst-9',
        repo: 'sub',
        method: 'git.bulkStage',
        params: { filePaths: ['a.txt'] }
      })
    ).rejects.toMatchObject({ code: 'action_failed' })
    // The write never reached the replaced checkout.
    expect(forwarded).toHaveBeenCalledTimes(1)
  })

  it('TC-001-15 异常：越界 repo 路径在调用前就被拒绝', async () => {
    const deps = fakeDeps()
    await expect(
      callGitOnWorkspace(deps, {
        workspaceId: 'repo::/Users/dev/app',
        repo: '../other',
        method: 'git.history',
        params: {}
      })
    ).rejects.toBeInstanceOf(PluginHostCallError)
    expect(deps.local).not.toHaveBeenCalled()
  })

  it('TC-001-17 异常：解析配对工作区失败时按固定文案拒绝，原文只进日志', async () => {
    // Why: hosts.list() 的拒绝发生在补发之前；若原样抛出，内部措辞就随 error.message 漏给插件。
    const deps = fakeDeps()
    deps.resolvePairedWorktreeId = async () => {
      throw new Error('hosts.list failed on /Users/dev/private')
    }
    await expect(
      callGitOnWorkspace(deps, {
        workspaceId: 'identity:wt2:runtime%3Aenv-1:inst-9',
        repo: '',
        method: 'git.history',
        params: {}
      })
    ).rejects.toMatchObject({
      code: 'action_failed',
      message: 'Orca could not complete this action',
      detail: 'hosts.list failed on /Users/dev/private'
    })
    expect(deps.local).not.toHaveBeenCalled()
    expect(deps.forwarded).not.toHaveBeenCalled()
  })

  it('TC-001-18 异常：具名拒绝与 AbortError 原样透传，不被固定文案覆盖', async () => {
    const refusal = new PluginHostCallError('conflict', 'the branch switch was refused')
    const refusalDeps = fakeDeps()
    refusalDeps.callLocal = vi.fn(async () => {
      throw refusal
    })
    await expect(
      callGitOnWorkspace(refusalDeps, {
        workspaceId: 'repo::/Users/dev/app',
        repo: '',
        method: 'git.history',
        params: {}
      })
    ).rejects.toBe(refusal)

    const abort = Object.assign(new Error('aborted'), { name: 'AbortError' })
    const abortDeps = fakeDeps()
    abortDeps.callLocal = vi.fn(async () => {
      throw abort
    })
    await expect(
      callGitOnWorkspace(abortDeps, {
        workspaceId: 'repo::/Users/dev/app',
        repo: '',
        method: 'git.history',
        params: {}
      })
    ).rejects.toBe(abort)
  })

  it('TC-021-1 正常：配对服务器声明仓库级写能力后，嵌套仓库提交被转发', async () => {
    const deps = fakeDeps({
      pairedWorktreeId: 'repo::/home/dev/app',
      pairedCapabilities: [GIT_REPO_SCOPED_WRITES_RUNTIME_CAPABILITY]
    })
    await callGitOnWorkspace(deps, {
      workspaceId: 'identity:wt2:runtime%3Aenv-1:inst-9',
      repo: 'sub',
      method: 'git.commit',
      params: { message: 'fix: x' }
    })
    expect(deps.forwarded).toHaveBeenCalledWith(
      'env-1',
      'git.commit',
      { worktree: 'identity:wt2:local:inst-9', repoPath: 'sub', message: 'fix: x' },
      undefined,
      3,
      undefined
    )
  })

  it('TC-021-2 边界：根仓提交不探测能力', async () => {
    const deps = fakeDeps({ pairedWorktreeId: 'repo::/home/dev/app' })
    await callGitOnWorkspace(deps, {
      workspaceId: 'identity:wt2:runtime%3Aenv-1:inst-9',
      repo: '',
      method: 'git.commit',
      params: { message: 'fix: x' }
    })
    expect(deps.forwarded).toHaveBeenCalledTimes(1)
    expect(deps.forwarded).toHaveBeenCalledWith(
      'env-1',
      'git.commit',
      { worktree: 'identity:wt2:local:inst-9', repoPath: '.', message: 'fix: x' },
      undefined,
      3,
      undefined
    )
  })

  it('TC-021-3 异常：未声明能力时嵌套仓库提交被拒绝且不转发写', async () => {
    const deps = fakeDeps({ pairedWorktreeId: 'repo::/home/dev/app' })
    await expect(
      callGitOnWorkspace(deps, {
        workspaceId: 'identity:wt2:runtime%3Aenv-1:inst-9',
        repo: 'sub',
        method: 'git.commit',
        params: { message: 'fix: x' }
      })
    ).rejects.toBeInstanceOf(PluginHostCallError)
    // Only the capability probe ran; the commit itself never reached the server.
    expect(deps.forwarded).toHaveBeenCalledTimes(1)
    expect(deps.forwarded).toHaveBeenCalledWith('env-1', 'status.get', {}, undefined, 3)
  })
})

describe('isWorkspaceRelativeRepo', () => {
  it('TC-001-16 边界：空串、单层与嵌套相对路径合法；绝对路径与上跳非法', () => {
    expect(isWorkspaceRelativeRepo('')).toBe(true)
    expect(isWorkspaceRelativeRepo('packages/app')).toBe(true)
    expect(isWorkspaceRelativeRepo('/abs')).toBe(false)
    expect(isWorkspaceRelativeRepo('..')).toBe(false)
    expect(isWorkspaceRelativeRepo('a/../../b')).toBe(false)
    expect(isWorkspaceRelativeRepo('C:\\abs')).toBe(false)
  })

  it('rejects a repo path that is not already normalised', () => {
    // Why: readers strip this prefix from a workspace-relative path, so `pkg/sub/` would look
    // like a different repository than `pkg/sub` and the stripped path would not match.
    expect(isWorkspaceRelativeRepo('packages/app/')).toBe(false)
    expect(isWorkspaceRelativeRepo('./packages/app')).toBe(false)
    expect(isWorkspaceRelativeRepo('packages//app')).toBe(false)
  })
})

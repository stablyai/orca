import { describe, expect, it, vi } from 'vitest'
import type { RuntimeRpcResponse } from '../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { BRANCH_SWITCH_REFUSED_CODE } from '../../../shared/git/branch-switch-target'
import type { PluginGitHostRelay } from '../workers/host-api/plugin-host-git-bindings'
import type { PluginGitHostDeps } from '../workers/host-api/plugin-git-host-router'
import { callGitOnWorkspace } from '../workers/host-api/plugin-git-host-router'
import {
  createPluginGitHostRelay,
  PLUGIN_GIT_HOST_RELAY_TIMEOUT_MS,
  PLUGIN_GIT_HOST_RELAY_WRITE_TIMEOUT_MS,
  type PluginGitHostRelayDeps
} from './plugin-git-host-relay'
import { SOURCE_CONTROL_GENERATION_TIMEOUT_MS } from '../../text-generation/execution/source-control-generation-limits'

const userDataPath = '/tmp/orca-user-data'

type RelayCall = PluginGitHostRelayDeps['callRuntimeEnvironment']

function reply(result: unknown): RuntimeRpcResponse<unknown> {
  return { id: 'req-1', ok: true, result, _meta: { runtimeId: 'rt-1' } }
}

function refusal(message: string, code = 'boom'): RuntimeRpcResponse<unknown> {
  return { id: 'req-1', ok: false, error: { code, message, data: undefined } }
}

function relay(options: { paired?: Record<string, string>; call?: RelayCall }): PluginGitHostRelay {
  const paired = options.paired ?? {}
  return createPluginGitHostRelay({
    userDataPath,
    resolvePairedWorktreeId: async (environmentId, instanceId) => {
      const worktreeId = paired[`${environmentId}\0${instanceId}`]
      return worktreeId ? { worktreeId, pairingRevision: 3 } : null
    },
    callRuntimeEnvironment: options.call ?? (async () => reply(null))
  })
}

describe('createPluginGitHostRelay', () => {
  it('TC-RELAY-1 正常：按环境与 instanceId 找到配对行的原始 id 与配对修订', async () => {
    const found = relay({
      paired: {
        'env-1\0inst-9': 'repo1::/home/dev/app',
        'env-1\0inst-10': 'repo1::/home/dev/other'
      }
    })
    await expect(found.resolvePairedWorktreeId('env-1', 'inst-10')).resolves.toEqual({
      worktreeId: 'repo1::/home/dev/other',
      pairingRevision: 3
    })
  })

  it('TC-RELAY-2 边界：环境或 instanceId 未命中时回答 null，不猜', async () => {
    const found = relay({ paired: { 'env-1\0inst-9': 'repo1::/home/dev/app' } })
    await expect(found.resolvePairedWorktreeId('env-2', 'inst-9')).resolves.toBeNull()
    await expect(found.resolvePairedWorktreeId('env-1', 'inst-missing')).resolves.toBeNull()
  })

  it('TC-RELAY-3 正常：转发成功时返回 result，并带上 15 秒连接预算、60 秒回复预算与取消信号', async () => {
    const call = vi.fn<RelayCall>(async () => reply({ items: [] }))
    const found = relay({ call })
    const signal = new AbortController().signal
    await expect(
      found.callRuntimeEnvironment('env-1', 'git.history', { worktree: 'id:a' }, signal)
    ).resolves.toEqual({ items: [] })
    expect(call).toHaveBeenCalledWith(
      userDataPath,
      'env-1',
      'git.history',
      { worktree: 'id:a' },
      15_000,
      undefined,
      undefined,
      { signal, responseTimeoutMs: 60_000 },
      undefined
    )
  })

  it('TC-RELAY-6 正常：配对修订作为期望修订传给底层调用', async () => {
    const call = vi.fn<RelayCall>(async () => reply(null))
    const found = relay({ call })

    await found.callRuntimeEnvironment('env-1', 'git.history', { worktree: 'id:a' }, undefined, 7)

    expect(call).toHaveBeenCalledWith(
      userDataPath,
      'env-1',
      'git.history',
      { worktree: 'id:a' },
      PLUGIN_GIT_HOST_RELAY_TIMEOUT_MS,
      7,
      undefined,
      { responseTimeoutMs: 60_000 },
      undefined
    )
  })

  it('TC-RELAY-7 正常：插件调用链把解析出的配对修订原样送到底层调用', async () => {
    const call = vi.fn<RelayCall>(async () => reply({ items: [] }))
    const found = relay({ paired: { 'env-1\0inst-9': 'repo::/home/dev/app' }, call })
    // The deps the binding builds: router -> relay -> transport.
    const deps: PluginGitHostDeps = {
      callLocal: async () => {
        throw new Error('a paired workspace must never run locally')
      },
      resolvePairedWorktreeId: found.resolvePairedWorktreeId,
      callRuntimeEnvironment: found.callRuntimeEnvironment
    }

    await callGitOnWorkspace(deps, {
      workspaceId: 'identity:wt2:runtime%3Aenv-1:inst-9',
      repo: '',
      method: 'git.history',
      params: {}
    })

    expect(call).toHaveBeenCalledWith(
      userDataPath,
      'env-1',
      'git.history',
      { worktree: 'identity:wt2:local:inst-9', repoPath: '.' },
      PLUGIN_GIT_HOST_RELAY_TIMEOUT_MS,
      3,
      undefined,
      { responseTimeoutMs: 60_000 },
      undefined
    )
  })

  it('TC-RELAY-8 正常：插件身份随转发调用原样传到底层', async () => {
    const call = vi.fn<RelayCall>(async () => reply(null))
    const found = relay({ call })
    const plugin = { key: 'acme.git', name: 'Acme Git' }

    await found.callRuntimeEnvironment('env-1', 'git.history', {}, undefined, 3, plugin)

    expect(call).toHaveBeenCalledWith(
      userDataPath,
      'env-1',
      'git.history',
      {},
      PLUGIN_GIT_HOST_RELAY_TIMEOUT_MS,
      3,
      undefined,
      { responseTimeoutMs: 60_000 },
      plugin
    )
  })

  it('distinguishes a missing scan method from an unreachable host without leaking details', async () => {
    const found = relay({ call: async () => refusal('/private/server/path', 'method_not_found') })
    await expect(
      found.callRuntimeEnvironment('env-1', 'worktree.scanGitRepos', {})
    ).rejects.toMatchObject({
      code: 'action_failed',
      message: expect.stringMatching(/^(?!.*private).*worktree\.scanGitRepos/)
    })
    await expect(found.callRuntimeEnvironment('env-1', 'git.history', {})).rejects.toMatchObject({
      message: 'Orca could not complete this action'
    })
  })

  it('TC-RELAY-4 异常：服务端拒绝映射为固定文案，原始措辞只留在 detail', async () => {
    const found = relay({
      call: async () => refusal('gitfile does not point to a valid repository: /srv/app/.git')
    })
    await expect(found.callRuntimeEnvironment('env-1', 'git.history', {})).rejects.toMatchObject({
      code: 'action_failed',
      message: 'Orca could not complete this action',
      detail: 'gitfile does not point to a valid repository: /srv/app/.git'
    })
  })

  it('TC-RELAY-5 异常：已知拒绝码按本地同一张映射表翻译', async () => {
    const found = relay({ call: async () => refusal('selector_not_found', 'selector_not_found') })
    await expect(found.callRuntimeEnvironment('env-1', 'git.history', {})).rejects.toMatchObject({
      code: 'action_failed',
      message: 'no workspace has this id'
    })
  })

  it('TC-RELAY-6 异常：传输失败原样抛出，不回落本机', async () => {
    const failure = new Error('unreachable')
    const found = relay({
      call: async () => {
        throw failure
      }
    })
    await expect(found.callRuntimeEnvironment('env-1', 'git.history', {})).rejects.toBe(failure)
  })

  it('TC-009-1 正常：每个写方法都使用 120 秒超时', async () => {
    // 新增的文件写方法（DP-20261208-01）走 runtime 的 bulk 名，必须与既有写方法同一预算；
    // commit 要付出钩子与 GPG 签名的时间，同样不是读预算。
    for (const method of [
      'git.fetch',
      'git.pull',
      'git.createBranch',
      'git.switchBranch',
      'git.bulkStage',
      'git.bulkUnstage',
      'git.bulkDiscard',
      'git.commit'
    ]) {
      const call = vi.fn<RelayCall>(async () => reply({ ok: true }))
      const found = relay({ call })

      await found.callRuntimeEnvironment('env-1', method, { worktree: 'id:a' })

      expect(call).toHaveBeenCalledWith(
        userDataPath,
        'env-1',
        method,
        { worktree: 'id:a' },
        PLUGIN_GIT_HOST_RELAY_WRITE_TIMEOUT_MS,
        undefined,
        undefined,
        {},
        undefined
      )
    }
  })

  it('TC-009-1b 正常：提交信息生成使用宿主侧生成预算，不是读预算', async () => {
    const call = vi.fn<RelayCall>(async () => reply({ success: true, message: 'message' }))
    const found = relay({ call })

    await found.callRuntimeEnvironment('env-1', 'git.generateCommitMessage', {})

    expect(call).toHaveBeenCalledWith(
      userDataPath,
      'env-1',
      'git.generateCommitMessage',
      {},
      SOURCE_CONTROL_GENERATION_TIMEOUT_MS,
      undefined,
      undefined,
      {},
      undefined
    )
  })

  it('TC-009-2 异常：写方法的冲突/拒绝保留服务端原文，code 为 action_failed', async () => {
    const message = 'Commit or stash the changes before switching branches.'
    const found = relay({
      call: async () => refusal(message, BRANCH_SWITCH_REFUSED_CODE)
    })
    await expect(
      found.callRuntimeEnvironment('env-1', 'git.switchBranch', { worktree: 'id:a' })
    ).rejects.toMatchObject({ code: 'action_failed', message })
  })

  it('TC-009-3 异常：写方法的其它失败用固定文案，不泄露服务端原文', async () => {
    const found = relay({
      call: async () => refusal('dial tcp 10.0.0.1:443: connect: refused', 'runtime_error')
    })
    const failure = await found
      .callRuntimeEnvironment('env-1', 'git.fetch', { worktree: 'id:a' })
      .catch((error: unknown) => error)
    expect(failure).toMatchObject({
      code: 'action_failed',
      message: 'Orca could not complete this action',
      detail: 'dial tcp 10.0.0.1:443: connect: refused'
    })
    expect(failure instanceof Error && failure.message).not.toContain('10.0.0.1')
  })
})

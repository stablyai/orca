import { describe, expect, it, vi } from 'vitest'
import type { RuntimeRpcResponse } from '../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { PluginGitHostRelay } from '../workers/host-api/plugin-host-git-bindings'
import {
  createPluginGitHostRelay,
  PLUGIN_GIT_HOST_RELAY_TIMEOUT_MS,
  type PluginGitHostRelayDeps
} from './plugin-git-host-relay'

const userDataPath = '/tmp/orca-user-data'

type RelayCall = PluginGitHostRelayDeps['callRuntimeEnvironment']

function reply(result: unknown): RuntimeRpcResponse<unknown> {
  return { id: 'req-1', ok: true, result, _meta: { runtimeId: 'rt-1' } }
}

function refusal(message: string): RuntimeRpcResponse<unknown> {
  return { id: 'req-1', ok: false, error: { code: 'boom', message, data: undefined } }
}

function relay(options: { paired?: Record<string, string>; call?: RelayCall }): PluginGitHostRelay {
  const paired = options.paired ?? {}
  return createPluginGitHostRelay({
    userDataPath,
    resolvePairedWorktreeId: async (environmentId, instanceId) =>
      paired[`${environmentId}\0${instanceId}`] ?? null,
    callRuntimeEnvironment: options.call ?? (async () => reply(null))
  })
}

describe('createPluginGitHostRelay', () => {
  it('TC-RELAY-1 正常：按环境与 instanceId 找到配对行的原始 worktreeId', async () => {
    const found = relay({
      paired: {
        'env-1\0inst-9': 'repo1::/home/dev/app',
        'env-1\0inst-10': 'repo1::/home/dev/other'
      }
    })
    await expect(found.resolvePairedWorktreeId('env-1', 'inst-10')).resolves.toBe(
      'repo1::/home/dev/other'
    )
  })

  it('TC-RELAY-2 边界：环境或 instanceId 未命中时回答 null，不猜', async () => {
    const found = relay({ paired: { 'env-1\0inst-9': 'repo1::/home/dev/app' } })
    await expect(found.resolvePairedWorktreeId('env-2', 'inst-9')).resolves.toBeNull()
    await expect(found.resolvePairedWorktreeId('env-1', 'inst-missing')).resolves.toBeNull()
  })

  it('TC-RELAY-3 正常：转发成功时返回 result，并带上 15 秒超时与取消信号', async () => {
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
      PLUGIN_GIT_HOST_RELAY_TIMEOUT_MS,
      undefined,
      undefined,
      { signal }
    )
  })

  it('TC-RELAY-4 异常：服务端拒绝时抛 PluginHostCallError(unavailable)', async () => {
    const found = relay({ call: async () => refusal('server refused') })
    await expect(found.callRuntimeEnvironment('env-1', 'git.history', {})).rejects.toMatchObject({
      code: 'unavailable',
      message: 'server refused'
    })
  })

  it('TC-RELAY-5 异常：传输失败原样抛出，不回落本机', async () => {
    const failure = new Error('unreachable')
    const found = relay({
      call: async () => {
        throw failure
      }
    })
    await expect(found.callRuntimeEnvironment('env-1', 'git.history', {})).rejects.toBe(failure)
  })
})

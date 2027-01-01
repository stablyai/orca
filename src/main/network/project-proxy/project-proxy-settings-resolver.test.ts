import { expect, it, vi } from 'vitest'
import { BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD } from '#shared/backend/backend-runtime-contract'
import { createBackendProjectProxySettingsResolver } from './project-proxy-settings-resolver'

it('resolves project proxy settings through the backend core IPC bridge', async () => {
  const call = vi.fn(async (_method: string, params: unknown) => {
    const { channel, args } = params as { channel: string; args: unknown[] }
    if (channel === 'projectHostSetups:list') {
      return [{ projectId: 'project-1', repoId: 'repo-1' }]
    }
    if (channel === 'projects:getProxySettings') {
      expect(args).toEqual([{ projectId: 'project-1' }])
      return {
        httpProxyUrl: 'http://project.example.com:3128',
        httpProxyBypassRules: 'localhost'
      }
    }
    throw new Error(`unexpected channel ${channel}`)
  })
  const resolve = createBackendProjectProxySettingsResolver(call)

  await expect(resolve({ kind: 'repo', id: 'repo-1' })).resolves.toEqual({
    httpProxyUrl: 'http://project.example.com:3128',
    httpProxyBypassRules: 'localhost'
  })
  expect(call).toHaveBeenCalledWith(BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD, {
    channel: 'projectHostSetups:list',
    senderId: 0,
    args: []
  })
})

it('returns null for a repo without a project host setup', async () => {
  const call = vi.fn(async () => [{ projectId: 'project-1', repoId: 'repo-1' }])
  const resolve = createBackendProjectProxySettingsResolver(call)

  await expect(resolve({ kind: 'repo', id: 'repo-2' })).resolves.toBeNull()
  expect(call).toHaveBeenCalledTimes(1)
})

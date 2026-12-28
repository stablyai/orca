import { describe, expect, it } from 'vitest'
import * as z from 'zod'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import { requestIgnoredPaths } from './mobile-ignored-paths-request'

const checkIgnoredParams = z.object({ worktree: z.string(), paths: z.array(z.string()) })

type Reply = { result: unknown } | { error: { code: string; message: string } }

function host(answer: (paths: string[]) => Reply) {
  const calls: { worktree: string; paths: string[] }[] = []
  return {
    calls,
    sendRequest: async (_method: string, params?: unknown): Promise<RpcResponse> => {
      const call = checkIgnoredParams.parse(params)
      calls.push(call)
      const reply = answer(call.paths)
      const base = { id: '1', _meta: { runtimeId: 'r' } }
      return 'error' in reply ? { ...base, ok: false, ...reply } : { ...base, ok: true, ...reply }
    }
  }
}

const refusal = (code: string, message: string): Reply => ({ error: { code, message } })

describe('requestIgnoredPaths', () => {
  it('shares one call per worktree and gives each folder only its own answers', async () => {
    const client = host((paths) => ({ result: paths.filter((path) => path.endsWith('.log')) }))
    const answers = await Promise.all([
      requestIgnoredPaths(client, 'id:a', ['x/1.log', 'x/1.ts']),
      requestIgnoredPaths(client, 'id:a', ['y/2.log']),
      requestIgnoredPaths(client, 'id:b', ['x/1.log'])
    ])
    expect(answers).toEqual([['x/1.log'], ['y/2.log'], ['x/1.log']])
    expect(client.calls).toEqual([
      { worktree: 'id:a', paths: ['x/1.log', 'x/1.ts', 'y/2.log'] },
      { worktree: 'id:b', paths: ['x/1.log'] }
    ])
  })

  it('keeps a refusal to the folder that caused it', async () => {
    const client = host((paths) =>
      paths.some((path) => path.startsWith('link/'))
        ? refusal('runtime_error', 'beyond a symbolic link')
        : { result: paths }
    )
    const answers = await Promise.allSettled([
      requestIgnoredPaths(client, 'id:a', ['x/1']),
      requestIgnoredPaths(client, 'id:a', ['link/2']),
      requestIgnoredPaths(client, 'id:a', ['y/3'])
    ])
    expect(answers).toEqual([
      { status: 'fulfilled', value: ['x/1'] },
      { status: 'rejected', reason: new Error('beyond a symbolic link') },
      { status: 'fulfilled', value: ['y/3'] }
    ])
  })

  it('answers every folder with nothing, in one call, when the host lacks the method', async () => {
    const client = host(() => refusal('method_not_found', 'Unknown method'))
    const answers = await Promise.all([
      requestIgnoredPaths(client, 'id:a', ['x/1']),
      requestIgnoredPaths(client, 'id:a', ['y/2'])
    ])
    expect(answers).toEqual([[], []])
    expect(client.calls).toHaveLength(1)
  })

  it('never exceeds the 2000-path host limit', async () => {
    const client = host((paths) => ({ result: paths }))
    const folder = (name: string, count: number) =>
      Array.from({ length: count }, (_, index) => `${name}/${index}`)
    const folders = [folder('x', 1500), folder('y', 501), folder('z', 1499)]
    const answers = await Promise.all(
      folders.map((paths) => requestIgnoredPaths(client, 'id:a', paths))
    )
    expect(answers).toEqual(folders)
    expect(client.calls.map((call) => call.paths.length)).toEqual([1500, 2000])
  })

  it('rejects every folder when the connection fails, then asks again on retry', async () => {
    const client = host((paths) => ({ result: paths }))
    const offline = { sendRequest: () => Promise.reject(new Error('offline')) }
    const failed = await Promise.allSettled([
      requestIgnoredPaths(offline, 'id:a', ['x/1']),
      requestIgnoredPaths(offline, 'id:a', ['y/2'])
    ])
    expect(failed.map((answer) => answer.status)).toEqual(['rejected', 'rejected'])
    expect(await requestIgnoredPaths(client, 'id:a', ['x/1'])).toEqual(['x/1'])
  })
})

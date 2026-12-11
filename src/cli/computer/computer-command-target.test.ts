import { afterEach, describe, expect, it, vi } from 'vitest'
import { RuntimeClient } from '../runtime/client'
import { getComputerCommandTarget } from './computer-command-target'

function clientWithSpy() {
  const client = new RuntimeClient('/tmp/orca-unused', 1_000, null, null)
  const call = vi.spyOn(client, 'call').mockImplementation(async () => ({
    id: 'req-1',
    ok: true,
    _meta: { runtimeId: 'rt' },
    result: { worktrees: [] }
  }))
  return { client, call }
}

describe('getComputerCommandTarget', () => {
  afterEach(() => vi.restoreAllMocks())

  it('rejects an empty --session instead of falling back to the caller worktree', async () => {
    const { client, call } = clientWithSpy()
    const flags = new Map<string, string | boolean>([
      ['app', 'Safari'],
      ['session', '']
    ])
    await expect(getComputerCommandTarget(flags, '/tmp', client)).rejects.toThrow(
      'Missing value for --session'
    )
    expect(call).not.toHaveBeenCalled()
  })

  it('rejects an empty --worktree even when --session is also passed', async () => {
    const { client, call } = clientWithSpy()
    const flags = new Map<string, string | boolean>([
      ['app', 'Safari'],
      ['session', 'session-1'],
      ['worktree', '']
    ])
    await expect(getComputerCommandTarget(flags, '/tmp', client)).rejects.toThrow(
      'Missing value for --worktree'
    )
    expect(call).not.toHaveBeenCalled()
  })

  it('still rejects when both --session and --worktree are provided', async () => {
    const { client, call } = clientWithSpy()
    const flags = new Map<string, string | boolean>([
      ['app', 'Safari'],
      ['session', 'session-1'],
      ['worktree', 'name:api']
    ])
    await expect(getComputerCommandTarget(flags, '/tmp', client)).rejects.toThrow(
      'Computer-use targeting accepts either --session or --worktree, not both'
    )
    expect(call).not.toHaveBeenCalled()
  })

  it('returns the session target when --session is set and --worktree is omitted', async () => {
    const { client, call } = clientWithSpy()
    const flags = new Map<string, string | boolean>([
      ['app', 'Safari'],
      ['session', 'session-1']
    ])
    await expect(getComputerCommandTarget(flags, '/tmp', client)).resolves.toEqual({
      session: 'session-1',
      app: 'Safari'
    })
    expect(call).not.toHaveBeenCalled()
  })

  it('still resolves the default worktree target when both --session and --worktree are omitted', async () => {
    const { client } = clientWithSpy()
    const flags = new Map<string, string | boolean>([['app', 'Safari']])
    await expect(getComputerCommandTarget(flags, '/tmp', client)).resolves.toEqual({
      app: 'Safari',
      worktree: undefined
    })
  })
})

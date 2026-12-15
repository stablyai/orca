import { expect, it, vi } from 'vitest'
import { RuntimeClient } from '../runtime/client'
import { WORKTREE_HANDLERS } from './worktree'

const listHandler = WORKTREE_HANDLERS['worktree list']!

function mockedClient() {
  const client = new RuntimeClient(process.cwd())
  const call = vi.spyOn(client, 'call').mockResolvedValue({
    id: 'call',
    ok: true,
    result: { worktrees: [] },
    _meta: { runtimeId: 'host' }
  })
  return { client, call }
}

it('refuses an explicitly empty --repo instead of silently listing every repository', async () => {
  const { client, call } = mockedClient()
  vi.spyOn(console, 'log').mockImplementation(() => {})
  try {
    await expect(
      listHandler({
        client,
        cwd: process.cwd(),
        flags: new Map<string, string | boolean>([['repo', '']]),
        json: true
      })
    ).rejects.toMatchObject({ code: 'invalid_argument', message: 'Missing value for --repo' })
    expect(call).not.toHaveBeenCalled()
  } finally {
    vi.restoreAllMocks()
  }
})

it('still passes a real --repo selector through to worktree.list', async () => {
  const { client, call } = mockedClient()
  vi.spyOn(console, 'log').mockImplementation(() => {})
  try {
    await listHandler({
      client,
      cwd: process.cwd(),
      flags: new Map<string, string | boolean>([['repo', 'acme/api']]),
      json: true
    })
    expect(call).toHaveBeenCalledTimes(1)
    expect(call.mock.calls[0][1]).toMatchObject({ repo: 'acme/api' })
  } finally {
    vi.restoreAllMocks()
  }
})

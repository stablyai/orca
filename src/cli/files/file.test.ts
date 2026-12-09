import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GitStatusEntry } from '../../shared/git/status/git-status-types'
import { dispatch } from '../dispatch/dispatch'
import { RuntimeClient } from '../runtime/client'

const entries: GitStatusEntry[] = [
  { path: 'src/new.ts', oldPath: 'src/old.ts', status: 'renamed', area: 'staged' },
  { path: 'src/edited.ts', status: 'modified', area: 'staged' },
  { path: 'src/moved.ts', oldPath: 'src/was.ts', status: 'renamed', area: 'unstaged' }
]

afterEach(() => {
  vi.restoreAllMocks()
})

describe('file open-changed', () => {
  it('sends the old path only for staged renames', async () => {
    const client = new RuntimeClient('/tmp/orca-unused', 1_000, null, null)
    const call = vi.spyOn(client, 'call').mockImplementation(async (method) => ({
      id: 'req-1',
      ok: true,
      _meta: { runtimeId: 'rt' },
      result:
        method === 'git.status'
          ? { entries }
          : { worktree: 'wt-1', relativePath: 'src/new.ts', kind: 'text', opened: true }
    }))
    vi.spyOn(console, 'log').mockImplementation(() => {})
    await dispatch(['file', 'open-changed'], {
      flags: new Map([['worktree', 'id:wt-1']]),
      client,
      cwd: '/tmp',
      json: true
    })
    // toEqual treats a missing oldPath and `oldPath: undefined` alike; both send the same JSON.
    const sent = call.mock.calls
      .filter(([method]) => method === 'files.openDiff')
      .map(([, params]) => params)
    const request = { worktree: 'id:wt-1', navigation: expect.any(String) }
    expect(sent).toEqual([
      { ...request, relativePath: 'src/new.ts', staged: true, oldPath: 'src/old.ts' },
      { ...request, relativePath: 'src/edited.ts', staged: true },
      { ...request, relativePath: 'src/moved.ts', staged: false }
    ])
  })
})

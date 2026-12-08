// A chat's child has no workspace env, so a folder several workspaces share is ambiguous until
// the host names the chat's own workspace (#59567).
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RUNTIME_SOURCE_ID_ENV } from '../../shared/remote-runtime/host-catalog/runtime-source-env'
import { RuntimeClient } from '../runtime/client'
import { getBrowserWorktreeSelector } from './workspace-selector'

const SESSION_ID = '3f2c9a1e-7b44-4d0a-9c1e-5a6b7c8d9e0f'
const shared = mkdtempSync(join(tmpdir(), 'orca-shared-folder-'))
const folder = (id: string) => ({
  id,
  projectGroupId: 'group',
  name: id,
  folderPath: shared,
  executionHostId: 'local',
  linkedTask: null
})

function chatClient(): RuntimeClient {
  const client = new RuntimeClient(join(shared, 'user-data'), 60_000, null, null)
  const results: Record<string, unknown> = {
    'worktree.list': { worktrees: [] },
    'folderWorkspace.list': { folderWorkspaces: [folder('one'), folder('two')] },
    'projectGroup.list': { groups: [] },
    'repo.list': { repos: [] },
    'orchestration.partyLocation': {
      location: { kind: 'chat', sessionId: SESSION_ID, worktreeId: 'folder:two' }
    }
  }
  vi.spyOn(client, 'call').mockImplementation(async (method, params) => {
    if (
      method === 'orchestration.partyLocation' &&
      JSON.stringify(params) !== JSON.stringify({ address: `orca_session_id:${SESSION_ID}` })
    ) {
      throw new Error('unexpected party address')
    }
    return { id: 'req', ok: true, _meta: { runtimeId: 'host' }, result: results[method] }
  })
  return client
}

beforeEach(() => {
  vi.stubEnv(RUNTIME_SOURCE_ID_ENV, '')
  vi.stubEnv('ORCA_WORKTREE_ID', '')
  vi.stubEnv('ORCA_WORKSPACE_ID', '')
  vi.stubEnv('ORCA_AGENT_SESSION_ID', SESSION_ID)
})
afterEach(() => vi.unstubAllEnvs())
afterAll(() => rmSync(shared, { recursive: true, force: true }))

describe('a chat in a folder several workspaces share', () => {
  it('targets its own workspace by default', async () => {
    await expect(getBrowserWorktreeSelector(new Map(), shared, chatClient())).resolves.toBe(
      'folder:two'
    )
  })

  it('targets its own workspace for --worktree active', async () => {
    const flags = new Map([['worktree', 'active']])
    await expect(getBrowserWorktreeSelector(flags, shared, chatClient())).resolves.toBe(
      'folder:two'
    )
  })
})

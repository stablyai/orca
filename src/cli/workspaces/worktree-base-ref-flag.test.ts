import { afterEach, expect, it, vi } from 'vitest'
import {
  FOLDER_WORKSPACE_UNIQUE_ID_MUTATION_RUNTIME_CAPABILITY,
  WORKTREE_BASE_REF_CHECK_RUNTIME_CAPABILITY,
  WORKTREE_BASE_REF_CLEAR_RUNTIME_CAPABILITY
} from '../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import { RuntimeClient } from '../runtime/client'
import { WORKTREE_HANDLERS } from './worktree'

type Refusal = {
  name: string
  worktree?: string
  flags: [string, string | boolean][]
  capabilities?: string[]
  code: 'invalid_argument' | 'incompatible_runtime'
}

const CURRENT_HOST = [
  FOLDER_WORKSPACE_UNIQUE_ID_MUTATION_RUNTIME_CAPABILITY,
  WORKTREE_BASE_REF_CLEAR_RUNTIME_CAPABILITY,
  WORKTREE_BASE_REF_CHECK_RUNTIME_CAPABILITY
]

afterEach(() => vi.restoreAllMocks())

it.each<Refusal>([
  {
    name: '--base-ref with --no-base-ref',
    flags: [
      ['base-ref', 'main'],
      ['no-base-ref', true]
    ],
    code: 'invalid_argument'
  },
  {
    name: '--base-ref on a folder workspace',
    worktree: 'folder:folder-1',
    flags: [['base-ref', 'main']],
    code: 'invalid_argument'
  },
  {
    name: '--no-base-ref on a folder workspace',
    worktree: 'folder:folder-1',
    flags: [['no-base-ref', true]],
    code: 'invalid_argument'
  },
  {
    name: '--base-ref on a host that would save it unchecked',
    flags: [['base-ref', 'main']],
    capabilities: [WORKTREE_BASE_REF_CLEAR_RUNTIME_CAPABILITY],
    code: 'incompatible_runtime'
  },
  {
    name: '--no-base-ref on a host that would ignore it',
    flags: [['no-base-ref', true]],
    capabilities: [],
    code: 'incompatible_runtime'
  }
])(
  'refuses $name before any write',
  async ({ worktree = 'id:repo::/w', flags, capabilities = CURRENT_HOST, code }) => {
    const client = new RuntimeClient(process.cwd())
    const call = vi.spyOn(client, 'call').mockResolvedValue({
      id: 'call',
      ok: true,
      result: { capabilities, folderWorkspace: { id: 'folder-1' }, worktree: { id: 'repo::/w' } },
      _meta: { runtimeId: 'host' }
    })
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await expect(
      WORKTREE_HANDLERS['worktree set']!({
        client,
        cwd: process.cwd(),
        flags: new Map([['worktree', worktree], ['comment', 'restacked'], ...flags]),
        json: true
      })
    ).rejects.toMatchObject({ code })
    expect(call.mock.calls.filter(([method]) => method !== 'status.get')).toEqual([])
  }
)

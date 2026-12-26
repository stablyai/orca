import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { COMMAND_SPECS } from '../specs/index'
import { normalizeCommandPositionals, parseArgs } from '../arguments/args'
import { specPaths } from '../discovery/command-spec'
import type { HandlerContext } from '../dispatch/dispatch'
import type { RuntimeClient } from '../runtime/client'
import { FILE_HANDLERS } from './file'

const selectorMocks = vi.hoisted(() => ({
  getOptionalWorktreeSelector: vi.fn(),
  resolveCurrentWorktreeSelector: vi.fn()
}))

vi.mock('../workspace-selection/workspace-selector', () => selectorMocks)

const CURRENT = 'id:repoA::/repos/current'
const HOST_ENV = [
  'ORCA_ORCHESTRATION_COMPATIBILITY_HOST_KIND',
  'ORCA_ORCHESTRATION_COMPATIBILITY_HOST_ID',
  'ORCA_ORCHESTRATION_COMPATIBILITY_HOST_INCARNATION',
  'ORCA_ORCHESTRATION_COMPATIBILITY_ATTACHMENT'
] as const

type ListedWorktree = { id: string; path: string; hostId?: string; taskFolderRoot?: string }

const savedEnv = new Map<string, string | undefined>()

beforeEach(() => {
  for (const key of HOST_ENV) {
    savedEnv.set(key, process.env[key])
    delete process.env[key]
  }
  selectorMocks.resolveCurrentWorktreeSelector.mockResolvedValue(CURRENT)
  selectorMocks.getOptionalWorktreeSelector.mockImplementation(
    async (flags: Map<string, string | boolean>) => {
      const value = flags.get('worktree')
      return typeof value === 'string' && value.length > 0 ? value : undefined
    }
  )
  vi.spyOn(console, 'log').mockImplementation(() => undefined)
})

afterEach(() => {
  vi.restoreAllMocks()
  for (const key of HOST_ENV) {
    const value = savedEnv.get(key)
    if (value === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = value
    }
  }
})

function clientFor(worktrees: ListedWorktree[]): {
  call: ReturnType<typeof vi.fn>
  client: RuntimeClient
} {
  const call = vi.fn(async (method: string, params: Record<string, unknown>) => {
    if (method === 'worktree.show') {
      const selector = String(params.worktree)
      const id = selector.startsWith('id:') ? selector.slice('id:'.length) : selector
      const found = worktrees.find((worktree) => worktree.id === id)
      if (!found) {
        throw new Error(`missing worktree ${selector}`)
      }
      return { result: { worktree: found } }
    }
    if (method === 'worktree.list') {
      return { result: { worktrees, totalCount: worktrees.length, truncated: false } }
    }
    if (method === 'files.open' || method === 'files.openDiff') {
      return {
        result: {
          opened: true,
          relativePath: params.relativePath,
          kind: 'text',
          worktree: params.worktree
        }
      }
    }
    if (method === 'git.status') {
      return { result: { entries: [], conflictOperation: 'unknown' } }
    }
    throw new Error(`unexpected ${method}`)
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: file open only reads client.call and client.isRemote.
  return { call, client: { call, isRemote: false } as unknown as RuntimeClient }
}

async function run(
  argv: string[],
  worktrees: ListedWorktree[],
  cwd = '/repos/current'
): Promise<ReturnType<typeof vi.fn>> {
  const paths = COMMAND_SPECS.flatMap((spec) => specPaths(spec))
  const parsed = normalizeCommandPositionals(COMMAND_SPECS, parseArgs(argv, paths, COMMAND_SPECS))
  const { call, client } = clientFor(worktrees)
  const ctx: HandlerContext = {
    flags: parsed.flags,
    client,
    cwd,
    json: true,
    rawArgs: argv
  }
  await FILE_HANDLERS['file open'](ctx)
  return call
}

describe('file open absolute worktree selection follow-ups', () => {
  it('keeps the member-qualified relative path when the absolute path is under the anchor', async () => {
    const call = await run(
      ['file', 'open', '/tasks/t/app/lib/x.ts', '--json'],
      [
        { id: 'task', path: '/tasks/t/app', taskFolderRoot: '/tasks/t' },
        { id: 'repoA::/repos/current', path: '/repos/current' }
      ]
    )
    expect(call.mock.calls.filter((entry) => entry[0] === 'files.open')).toEqual([
      [
        'files.open',
        {
          worktree: 'id:task',
          relativePath: 'app/lib/x.ts',
          navigation: 'caller',
          allowTaskFolderMembers: true
        }
      ]
    ])
  })

  it('opens a nested worktree when the cwd worktree is its parent', async () => {
    selectorMocks.resolveCurrentWorktreeSelector.mockResolvedValue('id:repoA::/repos/feature')
    const call = await run(
      ['file', 'open', '/repos/feature/nested/README.md', '--json'],
      [
        { id: 'repoA::/repos/feature', path: '/repos/feature' },
        { id: 'repoA::/repos/feature/nested', path: '/repos/feature/nested' }
      ],
      '/repos/feature'
    )
    expect(call.mock.calls.filter((entry) => entry[0] === 'files.open')).toEqual([
      [
        'files.open',
        {
          worktree: 'id:repoA::/repos/feature/nested',
          relativePath: 'README.md',
          navigation: 'caller',
          allowTaskFolderMembers: true
        }
      ]
    ])
  })

  it('keeps a folder workspace when worktree.list has no matching row', async () => {
    selectorMocks.resolveCurrentWorktreeSelector.mockResolvedValue('folder:group')
    const call = vi.fn(async (method: string, params: Record<string, unknown>) => {
      if (method === 'worktree.show') {
        expect(params.worktree).toBe('folder:group')
        return { result: { worktree: { id: 'group', path: '/projects/group' } } }
      }
      if (method === 'worktree.list') {
        return {
          result: {
            worktrees: [{ id: 'repoA::/repos/current', path: '/repos/current' }],
            totalCount: 1,
            truncated: false
          }
        }
      }
      if (method === 'files.open') {
        return {
          result: {
            opened: true,
            relativePath: params.relativePath,
            kind: 'text',
            worktree: params.worktree
          }
        }
      }
      throw new Error(`unexpected ${method}`)
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: file open only reads client.call and client.isRemote.
    const client = { call, isRemote: false } as unknown as RuntimeClient
    const paths = COMMAND_SPECS.flatMap((spec) => specPaths(spec))
    const parsed = normalizeCommandPositionals(
      COMMAND_SPECS,
      parseArgs(['file', 'open', '/projects/group/sub/a.ts', '--json'], paths, COMMAND_SPECS)
    )
    const ctx: HandlerContext = {
      flags: parsed.flags,
      client,
      cwd: '/projects/group/sub',
      json: true,
      rawArgs: ['file', 'open', '/projects/group/sub/a.ts', '--json']
    }
    await FILE_HANDLERS['file open'](ctx)
    expect(call.mock.calls.filter((entry) => entry[0] === 'files.open')).toEqual([
      [
        'files.open',
        {
          worktree: 'folder:group',
          relativePath: 'sub/a.ts',
          navigation: 'caller',
          allowTaskFolderMembers: true
        }
      ]
    ])
  })

  it('forwards the staged rename source from the matched worktree', async () => {
    const worktrees = [
      { id: 'repoA::/repos/current', path: '/repos/current' },
      { id: 'repoA::/repos/feature', path: '/repos/feature' }
    ]
    const call = vi.fn(async (method: string, params: Record<string, unknown>) => {
      if (method === 'worktree.show') {
        const selector = String(params.worktree)
        const id = selector.startsWith('id:') ? selector.slice('id:'.length) : selector
        const found = worktrees.find((worktree) => worktree.id === id)
        if (!found) {
          throw new Error(`missing worktree ${selector}`)
        }
        return { result: { worktree: found } }
      }
      if (method === 'worktree.list') {
        return { result: { worktrees, totalCount: worktrees.length, truncated: false } }
      }
      if (method === 'git.status') {
        expect(params.worktree).toBe('id:repoA::/repos/feature')
        return {
          result: {
            entries: [{ path: 'new.ts', area: 'staged', status: 'renamed', oldPath: 'old.ts' }],
            conflictOperation: 'unknown'
          }
        }
      }
      if (method === 'files.openDiff') {
        return {
          result: {
            opened: true,
            relativePath: params.relativePath,
            kind: 'text',
            worktree: params.worktree
          }
        }
      }
      throw new Error(`unexpected ${method}`)
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: file diff only reads client.call and client.isRemote.
    const client = { call, isRemote: false } as unknown as RuntimeClient
    const paths = COMMAND_SPECS.flatMap((spec) => specPaths(spec))
    const argv = ['file', 'diff', '/repos/feature/new.ts', '--staged', '--json']
    const parsed = normalizeCommandPositionals(COMMAND_SPECS, parseArgs(argv, paths, COMMAND_SPECS))
    await FILE_HANDLERS['file diff']({
      flags: parsed.flags,
      client,
      cwd: '/repos/current',
      json: true,
      rawArgs: argv
    })
    expect(call.mock.calls.filter((entry) => entry[0] === 'files.openDiff')).toEqual([
      [
        'files.openDiff',
        {
          worktree: 'id:repoA::/repos/feature',
          relativePath: 'new.ts',
          staged: true,
          navigation: 'caller',
          oldPath: 'old.ts',
          allowTaskFolderMembers: true
        }
      ]
    ])
  })
})

import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { COMMAND_SPECS } from '../specs/index'
import { normalizeCommandPositionals, parseArgs } from '../arguments/args'
import { specPaths } from '../discovery/command-spec'
import type { HandlerContext } from '../dispatch/dispatch'
import type { RuntimeClient } from '../runtime/client'
import { resolveFileOpenTarget } from './file-open-absolute-worktree'
import { RuntimeClientError } from '../runtime/connection/types'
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

function clientFor(
  worktrees: ListedWorktree[],
  truncated = false,
  isRemote = false
): {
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
      return { result: { worktrees, totalCount: worktrees.length, truncated } }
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
    throw new Error(`unexpected ${method}`)
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: file open only reads client.call and client.isRemote.
  return { call, client: { call, isRemote } as unknown as RuntimeClient }
}

async function run(
  command: 'file open' | 'file diff',
  argv: string[],
  worktrees: ListedWorktree[],
  truncated = false,
  cwd = '/repos/current'
): Promise<ReturnType<typeof vi.fn>> {
  const paths = COMMAND_SPECS.flatMap((spec) => specPaths(spec))
  const parsed = normalizeCommandPositionals(COMMAND_SPECS, parseArgs(argv, paths, COMMAND_SPECS))
  const { call, client } = clientFor(worktrees, truncated)
  const ctx: HandlerContext = {
    flags: parsed.flags,
    client,
    cwd,
    json: true,
    rawArgs: argv
  }
  await FILE_HANDLERS[command](ctx)
  return call
}

const catalog: ListedWorktree[] = [
  { id: 'repoA::/repos/current', path: '/repos/current' },
  { id: 'repoA::/repos/feature', path: '/repos/feature' },
  { id: 'repoA::/repos/feature/nested', path: '/repos/feature/nested' },
  { id: 'repoB::/repos/feature', path: '/repos/feature', hostId: 'ssh:box' }
]

describe('file open absolute paths outside the selected worktree', () => {
  it('resolves a leading ./ from the cwd inside the current worktree', async () => {
    const call = await run('file open', ['file', 'open', './src/App.tsx', '--json'], catalog)
    expect(call.mock.calls.filter((entry) => entry[0] === 'files.open')).toEqual([
      [
        'files.open',
        {
          worktree: CURRENT,
          relativePath: 'src/App.tsx',
          navigation: 'caller',
          allowTaskFolderMembers: true
        }
      ]
    ])
  })

  it('opens a leading ./ that leaves the current worktree in the worktree that contains it', async () => {
    const call = await run(
      'file open',
      ['file', 'open', './../feature/README.md', '--json'],
      catalog
    )
    expect(call.mock.calls.filter((entry) => entry[0] === 'files.open')).toEqual([
      [
        'files.open',
        {
          worktree: 'id:repoA::/repos/feature',
          relativePath: 'README.md',
          navigation: 'caller',
          allowTaskFolderMembers: true
        }
      ]
    ])
  })

  it('opens an absolute path in the other registered worktree', async () => {
    const call = await run(
      'file open',
      ['file', 'open', '/repos/feature/README.md', '--json'],
      catalog
    )
    expect(call.mock.calls.filter((entry) => entry[0] === 'files.open')).toEqual([
      [
        'files.open',
        {
          worktree: 'id:repoA::/repos/feature',
          relativePath: 'README.md',
          navigation: 'caller',
          allowTaskFolderMembers: true
        }
      ]
    ])
    expect(call.mock.calls.find((entry) => entry[0] === 'worktree.list')?.[1]).toEqual({
      limit: 10000
    })
  })

  it('opens a task-folder member path via taskFolderRoot when the anchor path misses', async () => {
    const call = await run(
      'file open',
      ['file', 'open', '/tasks/t/lib/x.ts', '--json'],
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
          relativePath: 'lib/x.ts',
          navigation: 'caller',
          allowTaskFolderMembers: true
        }
      ]
    ])
  })

  it('opens an absolute path when no workspace contains the cwd', async () => {
    selectorMocks.resolveCurrentWorktreeSelector.mockRejectedValue(
      new RuntimeClientError(
        'selector_not_found',
        'No Orca workspace contains the current directory: /tmp/outside'
      )
    )
    const paths = COMMAND_SPECS.flatMap((spec) => specPaths(spec))
    const openArgv = ['file', 'open', '/repos/feature/README.md', '--json']
    const openParsed = normalizeCommandPositionals(
      COMMAND_SPECS,
      parseArgs(openArgv, paths, COMMAND_SPECS)
    )
    const opened = clientFor(catalog)
    await FILE_HANDLERS['file open']({
      flags: openParsed.flags,
      client: opened.client,
      cwd: '/tmp/outside',
      json: true,
      rawArgs: openArgv
    })
    expect(opened.call.mock.calls.filter((entry) => entry[0] === 'files.open')).toEqual([
      [
        'files.open',
        {
          worktree: 'id:repoA::/repos/feature',
          relativePath: 'README.md',
          navigation: 'caller',
          allowTaskFolderMembers: true
        }
      ]
    ])
    expect(opened.call.mock.calls.map((entry) => entry[0])).toEqual(['worktree.list', 'files.open'])

    const diffArgv = ['file', 'diff', '/repos/feature/README.md', '--json']
    const diffParsed = normalizeCommandPositionals(
      COMMAND_SPECS,
      parseArgs(diffArgv, paths, COMMAND_SPECS)
    )
    const diffed = clientFor(catalog)
    await FILE_HANDLERS['file diff']({
      flags: diffParsed.flags,
      client: diffed.client,
      cwd: '/tmp/outside',
      json: true,
      rawArgs: diffArgv
    })
    expect(diffed.call.mock.calls.filter((entry) => entry[0] === 'files.openDiff')).toEqual([
      [
        'files.openDiff',
        {
          worktree: 'id:repoA::/repos/feature',
          relativePath: 'README.md',
          staged: false,
          navigation: 'caller',
          allowTaskFolderMembers: true
        }
      ]
    ])
    expect(diffed.call.mock.calls.map((entry) => entry[0])).toEqual([
      'worktree.list',
      'files.openDiff'
    ])
  })

  it('collapses parent segments before the no-cwd containment match', async () => {
    selectorMocks.resolveCurrentWorktreeSelector.mockRejectedValue(
      new RuntimeClientError(
        'selector_not_found',
        'No Orca workspace contains the current directory: /tmp/outside'
      )
    )
    const paths = COMMAND_SPECS.flatMap((spec) => specPaths(spec))
    const argv = ['file', 'open', '/repos/feature/../other/README.md', '--json']
    const parsed = normalizeCommandPositionals(COMMAND_SPECS, parseArgs(argv, paths, COMMAND_SPECS))
    const opened = clientFor([...catalog, { id: 'repoA::/repos/other', path: '/repos/other' }])
    await FILE_HANDLERS['file open']({
      flags: parsed.flags,
      client: opened.client,
      cwd: '/tmp/outside',
      json: true,
      rawArgs: argv
    })
    expect(opened.call.mock.calls.filter((entry) => entry[0] === 'files.open')).toEqual([
      [
        'files.open',
        {
          worktree: 'id:repoA::/repos/other',
          relativePath: 'README.md',
          navigation: 'caller',
          allowTaskFolderMembers: true
        }
      ]
    ])
  })

  it.each(['/repos/feature/../other/README.md', '/repos/current/../other/README.md'])(
    'opens the normalized absolute path %s in its containing worktree',
    async (path) => {
      const call = await run(
        'file open',
        ['file', 'open', path, '--json'],
        [...catalog, { id: 'repoA::/repos/other', path: '/repos/other' }]
      )
      expect(call.mock.calls.filter((entry) => entry[0] === 'files.open')).toEqual([
        [
          'files.open',
          {
            worktree: 'id:repoA::/repos/other',
            relativePath: 'README.md',
            navigation: 'caller',
            allowTaskFolderMembers: true
          }
        ]
      ])
    }
  )

  it('does not list worktrees when show fails after the cwd workspace resolves', async () => {
    const paths = COMMAND_SPECS.flatMap((spec) => specPaths(spec))
    const argv = ['file', 'open', '/repos/feature/README.md', '--json']
    const parsed = normalizeCommandPositionals(COMMAND_SPECS, parseArgs(argv, paths, COMMAND_SPECS))
    const call = vi.fn(async (method: string) => {
      if (method === 'worktree.show') {
        throw new RuntimeClientError('selector_not_found', 'missing worktree')
      }
      if (method === 'worktree.list') {
        return { result: { worktrees: catalog } }
      }
      throw new Error(`unexpected ${method}`)
    })
    await expect(
      FILE_HANDLERS['file open']({
        flags: parsed.flags,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: file open only reads client.call and client.isRemote.
        client: { call, isRemote: false } as unknown as HandlerContext['client'],
        cwd: '/repos/current',
        json: true,
        rawArgs: argv
      })
    ).rejects.toMatchObject({ code: 'selector_not_found', message: 'missing worktree' })
    expect(call.mock.calls.map((entry) => entry[0])).toEqual(['worktree.show'])
  })

  it('opens a nested worktree instead of its parent', async () => {
    const call = await run(
      'file open',
      ['file', 'open', '/repos/feature/nested/README.md', '--json'],
      catalog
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

  it('rejects a path outside every registered worktree before files.open', async () => {
    const paths = COMMAND_SPECS.flatMap((spec) => specPaths(spec))
    const argv = ['file', 'open', '/home/AGENTS.md', '--json']
    const parsed = normalizeCommandPositionals(COMMAND_SPECS, parseArgs(argv, paths, COMMAND_SPECS))
    const { call, client } = clientFor(catalog)
    const ctx: HandlerContext = {
      flags: parsed.flags,
      client,
      cwd: '/repos/current',
      json: true,
      rawArgs: argv
    }
    await expect(FILE_HANDLERS['file open'](ctx)).rejects.toMatchObject({
      code: 'invalid_argument',
      message: 'That absolute path is outside every registered worktree.',
      data: {
        nextSteps: [
          'Pass --worktree path:<workspace> when the file is in a folder workspace or on another host (`orca worktree ps --json`).',
          'Registering a folder with `orca repo add --path <dir> --kind folder` does not select it. Retry with --worktree path:<dir>.'
        ]
      }
    })
    expect(call.mock.calls.map((entry) => entry[0])).toEqual(['worktree.show', 'worktree.list'])
  })

  it.each(['/repos/feature/README.md', '/repos/current/../feature/README.md'])(
    'does not retarget %s when --worktree was explicit',
    async (path) => {
      const paths = COMMAND_SPECS.flatMap((spec) => specPaths(spec))
      const argv = ['file', 'open', path, '--worktree', CURRENT, '--json']
      const parsed = normalizeCommandPositionals(
        COMMAND_SPECS,
        parseArgs(argv, paths, COMMAND_SPECS)
      )
      const { call, client } = clientFor(catalog)
      const ctx: HandlerContext = {
        flags: parsed.flags,
        client,
        cwd: '/repos/current',
        json: true,
        rawArgs: argv
      }
      await expect(FILE_HANDLERS['file open'](ctx)).rejects.toMatchObject({
        code: 'invalid_argument',
        message: 'That absolute path is outside the selected worktree.'
      })
      expect(call.mock.calls.map((entry) => entry[0])).toEqual(['worktree.show'])
    }
  )

  it('keeps a relative path scoped to the selected worktree even when a sibling could open it', async () => {
    await expect(
      run('file diff', ['file', 'diff', '../feature/README.md', '--json'], catalog)
    ).rejects.toMatchObject({ code: 'invalid_argument' })
  })

  it('does not tell a remote client to omit --worktree', async () => {
    const paths = COMMAND_SPECS.flatMap((spec) => specPaths(spec))
    const argv = ['file', 'open', '/repos/feature/README.md', '--worktree', CURRENT, '--json']
    const parsed = normalizeCommandPositionals(COMMAND_SPECS, parseArgs(argv, paths, COMMAND_SPECS))
    const { client } = clientFor(catalog, false, true)
    const ctx: HandlerContext = {
      flags: parsed.flags,
      client,
      cwd: '/repos/current',
      json: true,
      rawArgs: argv
    }
    await expect(FILE_HANDLERS['file open'](ctx)).rejects.toMatchObject({
      code: 'invalid_argument',
      message: 'That absolute path is outside the selected worktree.',
      data: {
        nextSteps: [
          'Pass --worktree path:<workspace> for the registered workspace that contains the file (`orca worktree ps --json`).'
        ]
      }
    })
  })

  it('asks for one selector when two local worktrees contain the path', async () => {
    const tied: ListedWorktree[] = [
      { id: 'repoA::/repos/current', path: '/repos/current' },
      { id: 'repoA::/repos/same', path: '/repos/same' },
      { id: 'repoB::/repos/same', path: '/repos/same' }
    ]
    const paths = COMMAND_SPECS.flatMap((spec) => specPaths(spec))
    const argv = ['file', 'open', '/repos/same/README.md', '--json']
    const parsed = normalizeCommandPositionals(COMMAND_SPECS, parseArgs(argv, paths, COMMAND_SPECS))
    const { call, client } = clientFor(tied)
    const ctx: HandlerContext = {
      flags: parsed.flags,
      client,
      cwd: '/repos/current',
      json: true,
      rawArgs: argv
    }
    await expect(FILE_HANDLERS['file open'](ctx)).rejects.toMatchObject({
      code: 'selector_ambiguous',
      message:
        'More than one registered worktree contains that absolute path. Pass --worktree with one selector.',
      data: {
        validSelectorForms: ['id:repoA::/repos/same', 'id:repoB::/repos/same']
      }
    })
    expect(call.mock.calls.map((entry) => entry[0])).toEqual(['worktree.show', 'worktree.list'])
  })

  it('does not open an ssh worktree for a local caller', async () => {
    const remoteOnly: ListedWorktree[] = [
      { id: 'repoA::/repos/current', path: '/repos/current' },
      { id: 'repoB::/repos/feature', path: '/repos/feature', hostId: 'ssh:box' }
    ]
    const paths = COMMAND_SPECS.flatMap((spec) => specPaths(spec))
    const argv = ['file', 'open', '/repos/feature/README.md', '--json']
    const parsed = normalizeCommandPositionals(COMMAND_SPECS, parseArgs(argv, paths, COMMAND_SPECS))
    const { call, client } = clientFor(remoteOnly)
    const ctx: HandlerContext = {
      flags: parsed.flags,
      client,
      cwd: '/repos/current',
      json: true,
      rawArgs: argv
    }
    await expect(FILE_HANDLERS['file open'](ctx)).rejects.toMatchObject({
      code: 'invalid_argument',
      message: 'That absolute path is outside every registered worktree.'
    })
    expect(call.mock.calls.some((entry) => entry[0] === 'files.open')).toBe(false)
  })

  it('does not open a runtime worktree for a local caller', async () => {
    const runtimeOnly: ListedWorktree[] = [
      { id: 'repoA::/repos/current', path: '/repos/current' },
      { id: 'repoB::/repos/feature', path: '/repos/feature', hostId: 'runtime:env-1' }
    ]
    const paths = COMMAND_SPECS.flatMap((spec) => specPaths(spec))
    const argv = ['file', 'open', '/repos/feature/README.md', '--json']
    const parsed = normalizeCommandPositionals(COMMAND_SPECS, parseArgs(argv, paths, COMMAND_SPECS))
    const { call, client } = clientFor(runtimeOnly)
    const ctx: HandlerContext = {
      flags: parsed.flags,
      client,
      cwd: '/repos/current',
      json: true,
      rawArgs: argv
    }
    await expect(FILE_HANDLERS['file open'](ctx)).rejects.toMatchObject({
      code: 'invalid_argument',
      message: 'That absolute path is outside every registered worktree.'
    })
    expect(call.mock.calls.some((entry) => entry[0] === 'files.open')).toBe(false)
  })

  it('keeps a shorter local worktree when a runtime row is a longer path match', async () => {
    const mixed: ListedWorktree[] = [
      { id: 'repoA::/repos/current', path: '/repos/current' },
      { id: 'repoA::/repos/feature', path: '/repos/feature' },
      {
        id: 'repoA::/repos/feature/nested',
        path: '/repos/feature/nested',
        hostId: 'runtime:env-1'
      }
    ]
    const call = await run(
      'file open',
      ['file', 'open', '/repos/feature/nested/README.md', '--json'],
      mixed
    )
    expect(call.mock.calls.filter((entry) => entry[0] === 'files.open')).toEqual([
      [
        'files.open',
        {
          worktree: 'id:repoA::/repos/feature',
          relativePath: 'nested/README.md',
          navigation: 'caller',
          allowTaskFolderMembers: true
        }
      ]
    ])
  })

  it('does not guess when the worktree list is truncated', async () => {
    const paths = COMMAND_SPECS.flatMap((spec) => specPaths(spec))
    const argv = ['file', 'open', '/repos/feature/README.md', '--json']
    const parsed = normalizeCommandPositionals(COMMAND_SPECS, parseArgs(argv, paths, COMMAND_SPECS))
    const { call, client } = clientFor(catalog, true)
    const ctx: HandlerContext = {
      flags: parsed.flags,
      client,
      cwd: '/repos/current',
      json: true,
      rawArgs: argv
    }
    await expect(FILE_HANDLERS['file open'](ctx)).rejects.toMatchObject({
      code: 'invalid_argument',
      message:
        'The worktree list was truncated, so this absolute path was not matched to another worktree.'
    })
    expect(call.mock.calls.map((entry) => entry[0])).toEqual(['worktree.show', 'worktree.list'])
  })

  it('opens a diff in the other registered worktree', async () => {
    const call = await run(
      'file diff',
      ['file', 'diff', '/repos/feature/README.md', '--json'],
      catalog
    )
    expect(call.mock.calls.filter((entry) => entry[0] === 'files.openDiff')).toEqual([
      [
        'files.openDiff',
        {
          worktree: 'id:repoA::/repos/feature',
          relativePath: 'README.md',
          staged: false,
          navigation: 'caller',
          allowTaskFolderMembers: true
        }
      ]
    ])
  })
})

it.skipIf(process.platform === 'win32').each(['absolute', 'cwd-relative', 'outside cwd'] as const)(
  'opens a POSIX symlink followed by .. in its physical worktree (%s)',
  async (spelling) => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), 'orca-file-open-parent-')))
    try {
      const current = join(base, 'current')
      const other = join(base, 'other')
      mkdirSync(current)
      mkdirSync(join(other, 'src'), { recursive: true })
      writeFileSync(join(current, 'README.md'), 'current')
      writeFileSync(join(other, 'README.md'), 'other')
      symlinkSync(join(other, 'src'), join(current, 'src-link'))
      const worktrees = [
        { id: 'current', path: current },
        { id: 'other', path: other }
      ]
      if (spelling === 'outside cwd') {
        selectorMocks.resolveCurrentWorktreeSelector.mockRejectedValue(
          new RuntimeClientError('selector_not_found', 'No workspace contains this directory')
        )
      } else {
        selectorMocks.resolveCurrentWorktreeSelector.mockResolvedValue('id:current')
      }
      const path = `${spelling === 'cwd-relative' ? '.' : current}/src-link/../README.md`
      const opened = await run(
        'file open',
        ['file', 'open', path],
        worktrees,
        false,
        spelling === 'outside cwd' ? base : current
      )
      expect(opened.mock.calls.find(([method]) => method === 'files.open')?.[1]).toEqual({
        worktree: 'id:other',
        relativePath: 'README.md',
        navigation: 'caller',
        allowTaskFolderMembers: true
      })
      await expect(
        run(
          'file open',
          ['file', 'open', path, '--worktree', 'id:current'],
          worktrees,
          false,
          current
        )
      ).rejects.toMatchObject({ code: 'invalid_argument' })
    } finally {
      rmSync(base, { recursive: true, force: true })
    }
  }
)

it.skipIf(process.platform === 'win32')('rejects a file followed by a parent segment', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-file-open-nondirectory-')))
  try {
    writeFileSync(join(root, 'notes.md'), 'notes')
    writeFileSync(join(root, 'README.md'), 'readme')
    await expect(
      run(
        'file open',
        ['file', 'open', `${root}/notes.md/../README.md`, '--worktree', 'id:repo'],
        [{ id: 'repo', path: root }]
      )
    ).rejects.toMatchObject({ code: 'invalid_argument' })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it('uses the directly named worktree and asks when only physical aliases match', async () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'orca-file-open-identities-')))
  try {
    const root = join(base, 'repo')
    const alias = join(base, 'another-name-for-the-same-repo')
    const unregisteredAlias = join(base, 'third-name')
    mkdirSync(root)
    writeFileSync(join(root, 'README.md'), 'repo')
    symlinkSync(root, alias, 'junction')
    symlinkSync(root, unregisteredAlias, 'junction')
    selectorMocks.resolveCurrentWorktreeSelector.mockRejectedValue(
      new RuntimeClientError('selector_not_found', 'No workspace contains this directory')
    )
    const catalog = [
      { id: 'direct', path: root },
      { id: 'alias', path: alias }
    ]
    const call = await run('file diff', ['file', 'diff', join(root, 'README.md')], catalog)
    expect(call.mock.calls.find(([method]) => method === 'files.openDiff')?.[1].worktree).toBe(
      'id:direct'
    )
    await expect(
      run('file diff', ['file', 'diff', join(unregisteredAlias, 'README.md')], catalog)
    ).rejects.toMatchObject({
      code: 'selector_ambiguous',
      data: { validSelectorForms: ['id:direct', 'id:alias'] }
    })
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

it('opens a physical absolute filename through an explicitly selected worktree alias', async () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'orca-file-open-alias-')))
  try {
    const root = join(base, 'repo')
    const alias = join(base, 'alias')
    mkdirSync(root)
    writeFileSync(join(root, 'README.md'), 'repo')
    symlinkSync(root, alias, 'junction')
    const opened = await run(
      'file open',
      ['file', 'open', join(root, 'README.md'), '--worktree', 'id:selected'],
      [{ id: 'selected', path: alias }]
    )
    expect(opened.mock.calls.find(([method]) => method === 'files.open')?.[1]).toEqual({
      worktree: 'id:selected',
      relativePath: 'README.md',
      navigation: 'caller',
      allowTaskFolderMembers: true
    })
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

it('opens a ./ path in a sibling worktree registered through a symlink', async () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'orca-file-open-sibling-')))
  try {
    mkdirSync(join(base, 'real', 'current'), { recursive: true })
    mkdirSync(join(base, 'real', 'feature'), { recursive: true })
    writeFileSync(join(base, 'real', 'feature', 'README.md'), 'ok')
    symlinkSync(join(base, 'real'), join(base, 'alias'), 'junction')
    const currentRoot = join(base, 'alias', 'current')
    const featureRoot = join(base, 'alias', 'feature')
    const call = vi.fn(async (method: string) => {
      if (method === 'worktree.show') {
        return { result: { worktree: { path: currentRoot } } }
      }
      if (method === 'worktree.list') {
        return {
          result: {
            worktrees: [
              { id: 'current', path: currentRoot },
              { id: 'feature', path: featureRoot }
            ]
          }
        }
      }
      throw new Error(`unexpected ${method}`)
    })
    const target = await resolveFileOpenTarget(
      {
        flags: new Map(),
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: resolveFileOpenTarget only reads client.call, client.isRemote, and cwd.
        client: { call, isRemote: false } as unknown as HandlerContext['client'],
        cwd: join(base, 'real', 'current'),
        json: false,
        rawArgs: []
      },
      'id:current',
      './../feature/README.md',
      false
    )
    expect(target).toEqual({ worktree: 'id:feature', relativePath: 'README.md' })
    const missing = await resolveFileOpenTarget(
      {
        flags: new Map(),
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: resolveFileOpenTarget only reads client.call, client.isRemote, and cwd.
        client: { call, isRemote: false } as unknown as HandlerContext['client'],
        cwd: join(base, 'real', 'current'),
        json: false,
        rawArgs: []
      },
      'id:current',
      './../feature/NEW.md',
      false
    )
    expect(missing).toEqual({ worktree: 'id:feature', relativePath: 'NEW.md' })
    const nestedRoot = join(base, 'real', 'feature', 'nested')
    mkdirSync(nestedRoot, { recursive: true })
    writeFileSync(join(nestedRoot, 'a.md'), 'ok')
    symlinkSync(join(base, 'real'), join(base, 'very-long-parent-alias'), 'junction')
    const nestedCall = vi.fn(async (method: string) => {
      if (method === 'worktree.show') {
        return { result: { worktree: { path: currentRoot } } }
      }
      if (method === 'worktree.list') {
        return {
          result: {
            worktrees: [
              { id: 'current', path: currentRoot },
              { id: 'parent', path: join(base, 'very-long-parent-alias') },
              { id: 'nested', path: nestedRoot }
            ]
          }
        }
      }
      throw new Error(`unexpected ${method}`)
    })
    const nested = await resolveFileOpenTarget(
      {
        flags: new Map(),
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: resolveFileOpenTarget only reads client.call, client.isRemote, and cwd.
        client: { call: nestedCall, isRemote: false } as unknown as HandlerContext['client'],
        cwd: join(base, 'real', 'current'),
        json: false,
        rawArgs: []
      },
      'id:current',
      join(nestedRoot, 'a.md'),
      false
    )
    expect(nested).toEqual({ worktree: 'id:nested', relativePath: 'a.md' })
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

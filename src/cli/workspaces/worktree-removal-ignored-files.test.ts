import { afterEach, expect, it, vi } from 'vitest'
import { runCliMain } from '../cli-main'
import { RuntimeClient } from '../runtime/client'
import { RuntimeRpcFailureError } from '../runtime/connection/types'
import { WORKTREE_REMOVE_REPLY_BEFORE_CALLER_STOP_RUNTIME_CAPABILITY } from '#shared/remote-runtime/protocol/worktree-runtime-capabilities'
import type { WorktreeAtRiskLocalFiles } from '#shared/worktree/removal/at-risk-local-files'

const WORKTREE_ID = 'repo-1::/work/probe'

/**
 * Runs `worktree rm` against a host whose at-risk scan reports the given files,
 * returning the removal's stderr warnings, parsed stdout JSON, and RPC methods called.
 */
async function runRmNamingIgnoredFiles(args: {
  force?: boolean
  json?: boolean
  atRisk?: WorktreeAtRiskLocalFiles | 'refuse' | 'error'
  ignored?: string[]
  errorIgnoredLookup?: boolean
  refuseIgnoredLookup?: boolean
  /** `removed` confirms deletion in-band; `pending` is the accepted-but-deleting flow. */
  removal?: 'removed' | 'pending'
}) {
  // A remote client never looks for its own caller, so the flow stops at the removal call.
  vi.stubEnv('ORCA_TERMINAL_HANDLE', '')
  vi.stubEnv('ORCA_PANE_KEY', '')
  vi.stubEnv('ORCA_AGENT_SESSION_ID', '')
  vi.stubEnv('ORCA_ENVIRONMENT', '')
  vi.stubEnv('ORCA_PAIRING_CODE', '')
  vi.stubEnv('ORCA_REMOTE_PAIRING', '')
  vi.stubEnv('ORCA_RUNTIME_SOURCE_ID', '')
  vi.stubEnv('ORCA_RUNTIME_SOURCE_INCARNATION', '')
  vi.stubEnv('ORCA_RUNTIME_SOURCE_PROFILE_PATH', '')
  const capabilities = [WORKTREE_REMOVE_REPLY_BEFORE_CALLER_STOP_RUNTIME_CAPABILITY]
  const calls: string[] = []
  vi.spyOn(RuntimeClient.prototype, 'call').mockImplementation(async (method, params) => {
    calls.push(method)
    let result: unknown
    if (method === 'worktree.show') {
      result = { worktree: { id: WORKTREE_ID, path: '/work/probe', hostId: 'local' } }
    } else if (method === 'status.get') {
      result = { capabilities }
    } else if (method === 'git.atRiskLocalFiles') {
      if (args.atRisk === 'refuse') {
        throw new RuntimeRpcFailureError({
          id: 'call',
          ok: false,
          error: { code: 'unknown-method', message: 'method not found' }
        })
      }
      if (args.atRisk === 'error') {
        throw new Error('connection lost')
      }
      result =
        args.atRisk === undefined
          ? { count: 0, samplePaths: [], paths: [], complete: true }
          : args.atRisk
    } else if (method === 'git.checkIgnored') {
      if (args.errorIgnoredLookup) {
        throw new Error('connection lost')
      }
      if (args.refuseIgnoredLookup) {
        throw new RuntimeRpcFailureError({
          id: 'call',
          ok: false,
          error: { code: 'unknown-method', message: 'method not found' }
        })
      }
      result = (args.ignored ?? []).filter((path) => requestedPaths(params).includes(path))
    } else if (method === 'worktree.rm') {
      result =
        args.removal === 'pending'
          ? { removed: false, removing: true, stopsCaller: true }
          : { removed: true }
    } else {
      throw new Error(`unexpected ${method}`)
    }
    return { id: 'call', ok: true, result, _meta: { runtimeId: 'host' } }
  })
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  const argv = ['worktree', 'rm', '--worktree', `id:${WORKTREE_ID}`]
  if (args.force) {
    argv.push('--force')
  }
  if (args.json) {
    argv.push('--json')
  }
  await runCliMain(argv, process.cwd())
  return {
    warnings: error.mock.calls.map((call) => String(call[0])),
    stdout: log.mock.calls.map((call) => String(call[0])),
    calls
  }
}

function requestedPaths(params: unknown): string[] {
  if (params && typeof params === 'object' && 'paths' in params && Array.isArray(params.paths)) {
    return params.paths.filter((path): path is string => typeof path === 'string')
  }
  return []
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  process.exitCode = undefined
})

it('names the ignored files a confirmed removal deleted (text mode warning)', async () => {
  const { warnings } = await runRmNamingIgnoredFiles({
    atRisk: {
      count: 1,
      samplePaths: ['.env'],
      paths: ['.env'],
      complete: true
    },
    ignored: ['.env']
  })
  expect(warnings.some((line) => line.startsWith('warning: removed ignored files'))).toBe(true)
  expect(warnings.some((line) => line.includes('.env'))).toBe(true)
  expect(process.exitCode).toBeUndefined()
})

it('never names tracked files git merely hides', async () => {
  const { warnings } = await runRmNamingIgnoredFiles({
    atRisk: {
      count: 2,
      samplePaths: ['.env', 'config.json'],
      paths: ['.env', 'config.json'],
      complete: true
    },
    ignored: ['.env']
  })
  const line = warnings.find((warning) => warning.startsWith('warning:')) ?? ''
  expect(line).toContain('.env')
  expect(line).not.toContain('config.json')
  // The leftover count is the tracked file, not an unlisted ignored one: no "and more".
  expect(line).not.toContain('and more')
})

it('reports ignored files in --json output instead of stderr', async () => {
  const { warnings, stdout } = await runRmNamingIgnoredFiles({
    json: true,
    atRisk: { count: 1, samplePaths: ['.env'], paths: ['.env'], complete: true },
    ignored: ['.env']
  })
  expect(warnings).toEqual([])
  const printed = JSON.parse(stdout.at(-1) ?? '{}')
  expect(printed.result.ignoredFilesRemoved).toEqual(['.env'])
  expect(printed.result.ignoredFilesRemovalPending).toBeUndefined()
})

it('says will-delete, not removed, while the accepted removal is still running', async () => {
  const text = await runRmNamingIgnoredFiles({
    removal: 'pending',
    atRisk: { count: 1, samplePaths: ['.env'], paths: ['.env'], complete: true },
    ignored: ['.env']
  })
  expect(text.warnings.some((line) => line.startsWith('warning: removal will delete'))).toBe(true)
  expect(text.warnings.some((line) => line.startsWith('warning: removed'))).toBe(false)

  vi.restoreAllMocks()
  const json = await runRmNamingIgnoredFiles({
    json: true,
    removal: 'pending',
    atRisk: { count: 1, samplePaths: ['.env'], paths: ['.env'], complete: true },
    ignored: ['.env']
  })
  const printed = JSON.parse(json.stdout.at(-1) ?? '{}')
  expect(printed.result.ignoredFilesRemovalPending).toEqual(['.env'])
  expect(printed.result.ignoredFilesRemoved).toBeUndefined()
})

it('marks capped scans as naming only part of the files', async () => {
  const { warnings } = await runRmNamingIgnoredFiles({
    atRisk: {
      count: 40,
      samplePaths: ['.env'],
      paths: ['.env'],
      complete: false
    },
    ignored: ['.env']
  })
  expect(warnings.some((line) => line.endsWith('and more'))).toBe(true)

  vi.restoreAllMocks()
  const { stdout } = await runRmNamingIgnoredFiles({
    json: true,
    atRisk: { count: 40, samplePaths: ['.env'], paths: ['.env'], complete: false },
    ignored: ['.env']
  })
  const printed = JSON.parse(stdout.at(-1) ?? '{}')
  expect(printed.result.ignoredFilesRemovalComplete).toBe(false)
})

it('names ignored folders without a second check, and skips checkIgnored when nothing is at risk', async () => {
  const { warnings, calls } = await runRmNamingIgnoredFiles({
    atRisk: { count: 1, samplePaths: ['notes/'], paths: ['notes/'], complete: true }
  })
  expect(warnings.some((line) => line.includes('notes/'))).toBe(true)
  expect(calls).not.toContain('git.checkIgnored')

  vi.restoreAllMocks()
  const empty = await runRmNamingIgnoredFiles({})
  expect(empty.calls).not.toContain('git.checkIgnored')
  expect(empty.warnings).toEqual([])
})

it('names ignored files even with --force, when hidden tracked edits skip the refusal', async () => {
  const { warnings } = await runRmNamingIgnoredFiles({
    force: true,
    atRisk: {
      count: 2,
      samplePaths: ['.env', 'config.json'],
      paths: ['.env', 'config.json'],
      complete: true,
      trackedEdits: true
    },
    ignored: ['.env']
  })
  expect(warnings.some((line) => line.includes('.env'))).toBe(true)
  expect(process.exitCode).toBeUndefined()
})

it('says nothing when the worktree holds no ignored files', async () => {
  const { warnings } = await runRmNamingIgnoredFiles({
    atRisk: { count: 1, samplePaths: ['config.json'], paths: ['config.json'], complete: true },
    ignored: []
  })
  expect(warnings).toEqual([])
})

it('keeps removing silently on hosts too old for the at-risk scan', async () => {
  const { warnings, stdout } = await runRmNamingIgnoredFiles({ atRisk: 'refuse' })
  expect(warnings).toEqual([])
  expect(stdout.at(-1)).toContain('removed: true')
})

it('never lets a --force scan hiccup block the removal it waived refusal for', async () => {
  const { warnings, stdout } = await runRmNamingIgnoredFiles({ force: true, atRisk: 'error' })
  expect(stdout.at(-1)).toContain('removed: true')
  expect(warnings).toEqual([])
})

it('names ignored files even when tracked edits fill the display sample', async () => {
  const { warnings } = await runRmNamingIgnoredFiles({
    atRisk: {
      count: 4,
      samplePaths: ['a.json', 'b.json', 'c.json'],
      paths: ['a.json', 'b.json', 'c.json', 'local.settings'],
      complete: true
    },
    ignored: ['local.settings']
  })
  const line = warnings.find((warning) => warning.startsWith('warning:')) ?? ''
  expect(line).toContain('local.settings')
  expect(line).not.toContain('a.json')
})

it('reports a capped scan that produced no names at all', async () => {
  const text = await runRmNamingIgnoredFiles({
    atRisk: { count: 0, samplePaths: [], paths: [], complete: false }
  })
  expect(text.warnings.some((line) => line.includes('cut short'))).toBe(true)

  vi.restoreAllMocks()
  const { stdout } = await runRmNamingIgnoredFiles({
    json: true,
    atRisk: { count: 0, samplePaths: [], paths: [], complete: false }
  })
  const printed = JSON.parse(stdout.at(-1) ?? '{}')
  expect(printed.result.ignoredFilesRemovalComplete).toBe(false)
  expect(printed.result.ignoredFilesRemoved).toBeUndefined()
})

it('marks the --json list partial when a complete scan left entries unclassified', async () => {
  const { warnings } = await runRmNamingIgnoredFiles({
    atRisk: {
      count: 4,
      samplePaths: ['.env'],
      paths: ['.env', 'a.cfg', 'notes.txt'],
      complete: true
    },
    ignored: ['.env']
  })
  expect(warnings.some((line) => line.endsWith('and more'))).toBe(true)

  vi.restoreAllMocks()
  const { stdout } = await runRmNamingIgnoredFiles({
    json: true,
    atRisk: {
      count: 4,
      samplePaths: ['.env'],
      paths: ['.env', 'a.cfg', 'notes.txt'],
      complete: true
    },
    ignored: ['.env']
  })
  const printed = JSON.parse(stdout.at(-1) ?? '{}')
  expect(printed.result.ignoredFilesRemoved).toEqual(['.env'])
  expect(printed.result.ignoredFilesRemovalComplete).toBe(false)
})

it('caps displayed names and says more follow', async () => {
  const many = Array.from({ length: 15 }, (_unused, index) => `local-${index}.json`)
  const { warnings, stdout } = await runRmNamingIgnoredFiles({
    json: true,
    atRisk: { count: 15, samplePaths: many.slice(0, 3), paths: many, complete: true },
    ignored: many
  })
  const printed = JSON.parse(stdout.at(-1) ?? '{}')
  expect(printed.result.ignoredFilesRemoved).toHaveLength(12)
  expect(printed.result.ignoredFilesRemovalComplete).toBe(false)
  void warnings
})

it('stays silent, not stalled, when naming ignored files hits a transport error', async () => {
  const { warnings, stdout } = await runRmNamingIgnoredFiles({
    atRisk: { count: 1, samplePaths: ['.env'], paths: ['.env'], complete: true },
    errorIgnoredLookup: true
  })
  expect(stdout.at(-1)).toContain('removed: true')
  // A failed classification cannot promise the list was complete, but never blocks removal.
  expect(warnings.some((line) => line.includes('cut short'))).toBe(true)
})

import { afterEach, expect, it, vi } from 'vitest'
import { runCliMain } from '../cli-main'
import { RuntimeClient } from '../runtime/client'
import type { RuntimeRequestSelection } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import {
  FOLDER_WORKSPACE_UNIQUE_ID_MUTATION_RUNTIME_CAPABILITY,
  WORKTREE_REMOVE_REPLY_BEFORE_CALLER_STOP_RUNTIME_CAPABILITY
} from '#shared/remote-runtime/protocol/worktree-runtime-capabilities'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  process.exitCode = undefined
})

const WORKTREE_ID = 'repo-1::/work/probe'

/** Runs `worktree rm` from a terminal inside the target against a host advertising `capabilities`. */
async function runRmFromOwnTerminal(
  selector: string,
  capabilities: string[],
  flags: string[] = [],
  fields: object = {}
) {
  vi.stubEnv('ORCA_TERMINAL_HANDLE', 'term_self')
  vi.stubEnv('ORCA_PANE_KEY', '')
  vi.stubEnv('ORCA_AGENT_SESSION_ID', '')
  // Any of these makes the client remote, and a remote client never looks for its caller.
  vi.stubEnv('ORCA_ENVIRONMENT', '')
  vi.stubEnv('ORCA_PAIRING_CODE', '')
  vi.stubEnv('ORCA_REMOTE_PAIRING', '')
  // A foreign runtime source makes the caller someone else's, so the lookup is skipped.
  vi.stubEnv('ORCA_RUNTIME_SOURCE_ID', '')
  vi.stubEnv('ORCA_RUNTIME_SOURCE_INCARNATION', '')
  vi.stubEnv('ORCA_RUNTIME_SOURCE_PROFILE_PATH', '')
  const sent: { method: string; params: unknown; timeoutMs?: number }[] = []
  vi.spyOn(RuntimeClient.prototype, 'call').mockImplementation(
    async (
      method,
      params,
      options?: { timeoutMs?: number; requestSelection?: RuntimeRequestSelection }
    ) => {
      let result: unknown
      if (method === 'worktree.show') {
        result = { worktree: { id: WORKTREE_ID, path: '/work/probe', hostId: 'local' } }
      } else if (method === 'terminal.show') {
        const folder = selector.startsWith('folder:')
        result = {
          terminal: { worktreeId: folder ? selector : WORKTREE_ID, executionHostId: 'local' }
        }
      } else if (method === 'status.get') {
        result = { capabilities }
      } else if (method === 'git.atRiskLocalFiles') {
        result = { count: 0, samplePaths: [], paths: [], complete: true }
      } else if (method === 'worktree.rm') {
        // The transport asks for params once the host status arrives; a refusal stops the send.
        const selected = options?.requestSelection?.paramsForStatus({ capabilities }) ?? params
        sent.push({ method, params: selected, timeoutMs: options?.timeoutMs })
        result = { ...fields, removed: false, removing: true, stopsCaller: true }
      } else if (method === 'folderWorkspace.delete') {
        sent.push({ method, params })
        result = { deleted: false, removing: true, stopsCaller: true }
      } else {
        throw new Error(`unexpected ${method}`)
      }
      return { id: 'call', ok: true, result, _meta: { runtimeId: 'host' } }
    }
  )
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  await runCliMain(['worktree', 'rm', '--worktree', selector, ...flags], process.cwd())
  return sent
}

it('sends nothing to an older host that would stop the calling terminal before replying', async () => {
  expect(await runRmFromOwnTerminal(`id:${WORKTREE_ID}`, [])).toEqual([])
  expect(process.exitCode).toBe(1)

  vi.restoreAllMocks()
  process.exitCode = undefined
  expect(
    await runRmFromOwnTerminal('folder:f1', [
      FOLDER_WORKSPACE_UNIQUE_ID_MUTATION_RUNTIME_CAPABILITY
    ])
  ).toEqual([])
  expect(process.exitCode).toBe(1)
})

it('asks a capable host to answer before stopping the calling terminal, for worktrees and folders', async () => {
  const capable = [
    FOLDER_WORKSPACE_UNIQUE_ID_MUTATION_RUNTIME_CAPABILITY,
    WORKTREE_REMOVE_REPLY_BEFORE_CALLER_STOP_RUNTIME_CAPABILITY
  ]
  // Without replyBeforeCallerStop the host stops this terminal before it can answer (#47665).
  for (const selector of [`id:${WORKTREE_ID}`, 'folder:f1']) {
    vi.restoreAllMocks()
    const [request] = await runRmFromOwnTerminal(selector, capable)
    expect(request?.params).toMatchObject({ replyBeforeCallerStop: true })
    expect(process.exitCode).toBeUndefined()
  }
})

const capableHost = [WORKTREE_REMOVE_REPLY_BEFORE_CALLER_STOP_RUNTIME_CAPABILITY]
it('requests automatic archive with the full deadline and prints one safe failure line', async () => {
  const [request] = await runRmFromOwnTerminal('name:probe', capableHost, [], {
    archiveHookFailed: {
      worktreePath: '/work/probe',
      outcome: 'exited',
      exitCode: 7,
      output: 'db\n\x1b]52;c;secret\x07down'
    }
  })
  expect(request).toMatchObject({
    params: { autoArchive: true, runHooks: false, worktree: 'id:repo-1::/work/probe' },
    timeoutMs: 300000
  })
  const warnings = vi.mocked(console.error).mock.calls.map((args) => args.join(' '))
  for (const warning of warnings) {
    expect(warning).not.toMatch(/\p{Cc}/u)
  }
  for (const args of vi.mocked(console.log).mock.calls) {
    expect(args.join(' ').replaceAll('\n', '')).not.toMatch(/\p{Cc}/u)
  }
  expect(warnings.filter((line) => /archive hook failed/i.test(line))).toEqual([
    expect.stringMatching(/^warning: .*exited 7.*db down$/)
  ])
})

it('silently skips on older hosts and preserves unrelated recovery warnings', async () => {
  const [request] = await runRmFromOwnTerminal(`id:${WORKTREE_ID}`, capableHost, ['--no-hooks'], {
    archiveHookSkipped: { reason: 'skipped' },
    warning:
      'orca.yaml archive hook skipped for /work/probe; pass --run-hooks to run it. Recover branch.'
  })
  expect(request).toMatchObject({ params: { runHooks: false }, timeoutMs: 180000 })
  expect(request.params).not.toHaveProperty('autoArchive')
  expect(console.error).toHaveBeenCalledWith('warning: Recover branch.')
  for (const args of [
    ...vi.mocked(console.error).mock.calls,
    ...vi.mocked(console.log).mock.calls
  ]) {
    expect(args.join(' ')).not.toMatch(/archive|skip|--run-hooks/i)
  }
})

it.each(['--run-hooks', '--allow-failed-archive-hook'])(
  'refuses --no-hooks combined with %s before removal',
  async (flag) => {
    expect(
      await runRmFromOwnTerminal(`id:${WORKTREE_ID}`, capableHost, ['--no-hooks', flag])
    ).toEqual([])
    expect(process.exitCode).toBe(1)
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('--no-hooks conflicts'))
  }
)

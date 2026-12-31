import { afterEach, expect, it, vi } from 'vitest'
import { runCliMain } from '../cli-main'
import { RuntimeClient } from '../runtime/client'
import type { RuntimeRequestSelection } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import {
  FOLDER_WORKSPACE_UNIQUE_ID_MUTATION_RUNTIME_CAPABILITY,
  WORKTREE_REMOVE_BRANCH_POLICY_RUNTIME_CAPABILITY,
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
  options?: {
    json?: boolean
    atRiskLocalFiles?: {
      count: number
      samplePaths: string[]
      paths?: string[]
      complete: boolean
    }
  }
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
  const sent: { method: string; params: unknown }[] = []
  vi.spyOn(RuntimeClient.prototype, 'call').mockImplementation(
    async (method, params, callOptions?: { requestSelection?: RuntimeRequestSelection }) => {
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
        result = options?.atRiskLocalFiles ?? {
          count: 0,
          samplePaths: [],
          paths: [],
          complete: true
        }
      } else if (method === 'worktree.rm') {
        // The transport asks for params once the host status arrives; a refusal stops the send.
        const selected = callOptions?.requestSelection?.paramsForStatus({ capabilities }) ?? params
        sent.push({ method, params: selected })
        result = { removed: false, removing: true, stopsCaller: true }
      } else if (method === 'folderWorkspace.delete') {
        sent.push({ method, params })
        result = { deleted: false, removing: true, stopsCaller: true }
      } else {
        throw new Error(`unexpected ${method}`)
      }
      return { id: 'call', ok: true, result, _meta: { runtimeId: 'host' } }
    }
  )
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  await runCliMain(
    ['worktree', 'rm', '--worktree', selector, ...(options?.json ? ['--json'] : [])],
    process.cwd()
  )
  return {
    sent,
    stdout: log.mock.calls.map(([line]) => String(line)).join('\n'),
    stderr: error.mock.calls.map(([line]) => String(line)).join('\n')
  }
}

it('sends nothing to an older host that would stop the calling terminal before replying', async () => {
  expect((await runRmFromOwnTerminal(`id:${WORKTREE_ID}`, [])).sent).toEqual([])
  expect(process.exitCode).toBe(1)

  vi.restoreAllMocks()
  process.exitCode = undefined
  expect(
    (
      await runRmFromOwnTerminal('folder:f1', [
        FOLDER_WORKSPACE_UNIQUE_ID_MUTATION_RUNTIME_CAPABILITY
      ])
    ).sent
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
    const {
      sent: [request]
    } = await runRmFromOwnTerminal(selector, capable)
    expect(request?.params).toMatchObject({ replyBeforeCallerStop: true })
    expect(process.exitCode).toBeUndefined()
  }
})

it('warns in pending tense with sanitized paths and attaches result.localOnlyFiles when removal stops the caller', async () => {
  const capable = [
    WORKTREE_REMOVE_BRANCH_POLICY_RUNTIME_CAPABILITY,
    WORKTREE_REMOVE_REPLY_BEFORE_CALLER_STOP_RUNTIME_CAPABILITY
  ]
  const atRiskLocalFiles = {
    count: 3,
    paths: ['.env\u001b[31m\nspoofed'],
    samplePaths: ['.env\u001b[31m\nspoofed'],
    complete: false
  }
  const textOut = await runRmFromOwnTerminal(`id:${WORKTREE_ID}`, capable, { atRiskLocalFiles })
  expect(textOut.stderr).toBe(
    [
      'warning: found 3 local-only files before removal (no copy in main checkout; removal pending):',
      '  .env spoofed',
      '  and 2 more',
      '  the pre-removal check stopped early; more local-only files may have been present'
    ].join('\n')
  )
  expect(textOut.stderr).toContain('removal pending')
  expect(textOut.stderr).not.toContain('removed')
  expect(textOut.stderr).not.toContain('\u001b')

  vi.restoreAllMocks()
  const jsonOut = await runRmFromOwnTerminal(`id:${WORKTREE_ID}`, capable, {
    json: true,
    atRiskLocalFiles
  })
  expect(jsonOut.stderr).toBe('')
  expect(JSON.parse(jsonOut.stdout).result.localOnlyFiles).toEqual({
    count: 3,
    paths: ['.env\u001b[31m\nspoofed'],
    complete: false
  })
})

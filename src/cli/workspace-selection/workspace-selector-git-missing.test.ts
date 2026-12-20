import { resolve as resolvePath } from 'node:path'
import { describe, expect, it } from 'vitest'
import { formatCliError } from '../output/cli-error'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError, RuntimeRpcFailureError } from '../runtime/connection/types'
import { resolveCurrentWorktreeSelection } from './workspace-selector'

function makeCliClient(
  handler: (method: string, params?: unknown) => Promise<unknown>
): RuntimeClient {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: resolveCurrentWorktreeSelection reads only isRemote and call.
  return {
    isRemote: false,
    call: handler
  } as unknown as RuntimeClient
}

describe('CLI missing Git selector errors', () => {
  it('formats git_not_found with next steps and without selector syntax hints', () => {
    const rpcFailure = new RuntimeRpcFailureError({
      id: 'req-1',
      ok: false,
      error: {
        code: 'git_not_found',
        message:
          'Git was not found on PATH while scanning "/repos/app" for workspace selector "path:/repos/app".',
        data: {
          selector: 'path:/repos/app',
          repoId: 'repo-1',
          repoPath: '/repos/app',
          nextSteps: [
            "Install Git or add the existing Git executable's directory to PATH, then restart Orca."
          ]
        }
      },
      _meta: { runtimeId: 'rt-1' }
    })

    const formatted = formatCliError(rpcFailure, { worktreeSelector: 'path:/repos/app' })
    expect(formatted).toContain('Git was not found on PATH')
    expect(formatted).toContain(
      "Next step: Install Git or add the existing Git executable's directory to PATH, then restart Orca."
    )
    expect(formatted).not.toContain('Valid selector forms')
  })

  it('rethrows git_not_found from worktree.show and keeps selector_not_found fallback message otherwise', async () => {
    const gitMissing = new RuntimeClientError('git_not_found', 'Git was not found on PATH')
    const missingClient = makeCliClient(async (method) => {
      if (method === 'worktree.list') {
        return { id: '1', ok: true, result: { worktrees: [] }, _meta: { runtimeId: 'rt' } }
      }
      if (method === 'folderWorkspace.list') {
        return { id: '2', ok: true, result: { folderWorkspaces: [] }, _meta: { runtimeId: 'rt' } }
      }
      if (method === 'repo.list') {
        return { id: '3', ok: true, result: { repos: [] }, _meta: { runtimeId: 'rt' } }
      }
      if (method === 'worktree.show') {
        throw gitMissing
      }
      throw new Error(`unexpected ${method}`)
    })
    await expect(resolveCurrentWorktreeSelection('/repos/app', missingClient)).rejects.toBe(
      gitMissing
    )

    const expectedFallback = {
      code: 'selector_not_found',
      message: `No Orca workspace contains the current directory: ${resolvePath('/repos/app')}`
    }
    for (const probeError of [
      new RuntimeClientError('selector_not_found', 'selector_not_found'),
      new RuntimeClientError('runtime_error', 'probe failed')
    ]) {
      const fallbackClient = makeCliClient(async (method) => {
        if (method === 'worktree.list') {
          return { id: '1', ok: true, result: { worktrees: [] }, _meta: { runtimeId: 'rt' } }
        }
        if (method === 'folderWorkspace.list') {
          return { id: '2', ok: true, result: { folderWorkspaces: [] }, _meta: { runtimeId: 'rt' } }
        }
        if (method === 'repo.list') {
          return { id: '3', ok: true, result: { repos: [] }, _meta: { runtimeId: 'rt' } }
        }
        if (method === 'worktree.show') {
          throw probeError
        }
        throw new Error(`unexpected ${method}`)
      })
      await expect(
        resolveCurrentWorktreeSelection('/repos/app', fallbackClient)
      ).rejects.toMatchObject(expectedFallback)
    }
  })

  it('probes the enclosing registered repository root when current runs from a subdirectory', async () => {
    const seen: unknown[] = []
    const gitMissing = new RuntimeClientError('git_not_found', 'Git was not found on PATH')
    const client = makeCliClient(async (method, params) => {
      if (method === 'worktree.list') {
        return { id: '1', ok: true, result: { worktrees: [] }, _meta: { runtimeId: 'rt' } }
      }
      if (method === 'folderWorkspace.list') {
        return { id: '2', ok: true, result: { folderWorkspaces: [] }, _meta: { runtimeId: 'rt' } }
      }
      if (method === 'repo.list') {
        return {
          id: '3',
          ok: true,
          result: {
            repos: [
              {
                id: 'repo-1',
                path: '/repos/app',
                displayName: 'app',
                badgeColor: 'blue',
                addedAt: 0,
                kind: 'git'
              }
            ]
          },
          _meta: { runtimeId: 'rt' }
        }
      }
      if (method === 'worktree.show') {
        seen.push(params)
        throw gitMissing
      }
      throw new Error(`unexpected ${method}`)
    })
    await expect(resolveCurrentWorktreeSelection('/repos/app/src', client)).rejects.toBe(gitMissing)
    expect(seen).toEqual([{ worktree: 'path:/repos/app' }])
  })
})

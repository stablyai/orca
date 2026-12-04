import { afterEach, expect, it, vi } from 'vitest'
import { WORKTREE_RUNTIME_CAPABILITIES } from '../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError, type RuntimeCallOptions } from '../runtime/connection/types'
import { WORKTREE_HANDLERS } from './worktree'
import { requestWorktreeRemoval } from './worktree-removal-request'

afterEach(() => {
  vi.unstubAllEnvs()
})

it('sends the selector directly to current runtimes without fetching the worktree catalog', async () => {
  const requests: { method: string; params: unknown }[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The recording client implements the call transport used by the removal request.
  const client = {
    call: async (method: string, params: unknown, options?: RuntimeCallOptions) => {
      requests.push({
        method,
        params:
          options?.requestSelection?.paramsForStatus({
            capabilities: WORKTREE_RUNTIME_CAPABILITIES
          }) ?? params
      })
      return { result: { removed: true } }
    }
  } as unknown as RuntimeClient

  await expect(
    requestWorktreeRemoval(client, {
      worktree: 'name:fixture',
      force: true,
      runHooks: false,
      allowFailedArchiveHook: false
    })
  ).resolves.toEqual({ result: { removed: true } })
  expect(requests).toEqual([
    {
      method: 'worktree.rm',
      params: {
        worktree: 'name:fixture',
        force: true,
        runHooks: false,
        allowFailedArchiveHook: false,
        allowUnverifiedPtyStop: true,
        waitForBackgroundRemoval: true,
        guardChildWorkers: true
      }
    }
  ])
})

it.each([750, 7_500])(
  'rejects missing or ambiguous selectors before caller presentation with %i worktrees',
  async (size) => {
    vi.stubEnv('ORCA_TERMINAL_HANDLE', 'term_caller')
    const catalog = Array.from({ length: size }, (_, i) => ({
      id: `repo::/work/checkout-${i}`,
      path: `/work/checkout-${i}`,
      displayName: `checkout-${i}`
    }))
    let terminalPresentations = 0
    let selections = 0
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The command uses this seeded RPC transport and the local/remote flag.
    const client = {
      isRemote: false,
      call: async (method: string, params: { worktree?: string }, options?: RuntimeCallOptions) => {
        if (method === 'terminal.show') {
          terminalPresentations++
          return { result: { terminal: { worktreeId: catalog[0].id, executionHostId: 'local' } } }
        }
        if (method === 'worktree.show' || method === 'worktree.rm') {
          options?.requestSelection?.paramsForStatus({
            capabilities: WORKTREE_RUNTIME_CAPABILITIES
          })
          selections++
          if (params.worktree === 'branch:ambiguous') {
            throw new RuntimeClientError('selector_ambiguous', 'More than one matching checkout')
          }
          const row = catalog.find(
            ({ path, displayName }) =>
              params.worktree === `path:${path}` || params.worktree === `name:${displayName}`
          )
          if (!row) {
            throw new RuntimeClientError('selector_not_found', 'Workspace not found')
          }
          return { result: { worktree: row } }
        }
        throw new Error(`Unexpected request ${method}`)
      }
    } as unknown as RuntimeClient

    for (const selector of [
      'name:missing',
      'path:/work/missing',
      'branch:missing',
      'id:repo::/work/missing',
      'identity:missing',
      'issue:missing',
      'missing',
      'branch:ambiguous'
    ]) {
      await expect(
        WORKTREE_HANDLERS['worktree rm']({
          client,
          cwd: '/work',
          json: true,
          flags: new Map<string, string | boolean>([
            ['worktree', selector],
            ['force', true]
          ])
        })
      ).rejects.toMatchObject({
        code: selector === 'branch:ambiguous' ? 'selector_ambiguous' : 'selector_not_found'
      })
    }
    expect({ selections, terminalPresentations }).toEqual({
      selections: 8,
      terminalPresentations: 0
    })
  }
)

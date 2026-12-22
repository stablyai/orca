import { expect, it, vi } from 'vitest'
import type { RpcContext } from '../../../core'
import type { RuntimeGitTarget } from '../../../../integrations/git/runtime-git-command-target'

vi.mock('../../../../../wsl/filesystem/wsl-unc-access-gate', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  assertWslUncPathRunning: vi.fn()
}))

const { assertWslUncPathRunning, WslDistroStoppedError } =
  await import('../../../../../wsl/filesystem/wsl-unc-access-gate')
const { RuntimeGitSyncCommands } =
  await import('../../../../integrations/git/runtime-git-sync-commands')
const { GIT_METHODS } = await import('./git')

it('refuses a safe-auto git.forkSync on a stopped distro instead of starting it', async () => {
  const path = '\\\\wsl.localhost\\orca-qa-f89\\home\\qa\\repo'
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the gate reads only the path and host.
  const target = { worktree: { path }, executionHostId: 'local' } as unknown as RuntimeGitTarget
  const runtime = new RuntimeGitSyncCommands({
    resolveRuntimeGitTarget: async () => target,
    getRuntimeSettings: () => ({})
  })
  const refusal = new WslDistroStoppedError('orca-qa-f89')
  vi.mocked(assertWslUncPathRunning).mockRejectedValue(refusal)
  const method = GIT_METHODS.find((entry) => entry.name === 'git.forkSync')!
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only `runtime`.
  const context = { runtime } as unknown as RpcContext
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: params match the method's schema.
  const handler = method.handler as (input: unknown, ctx: RpcContext) => Promise<unknown>
  const params = method.params!.parse({
    worktree: 'id:repo-1::wt',
    expectedUpstream: { owner: 'acme', repo: 'widgets' },
    background: true
  })

  await expect(handler(params, context)).rejects.toBe(refusal)
})

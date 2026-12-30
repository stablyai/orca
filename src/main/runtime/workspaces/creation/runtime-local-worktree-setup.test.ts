import { describe, expect, it, vi } from 'vitest'
import type { WorkspaceHookOwner } from '#shared/workspace-setup/hooks/workspace-hook-owner'
import type { OrcaHooks } from '#shared/workspace-setup/orca-yaml-hook-types'
import { getDefaultRepoHookSettings } from '#shared/workspace-setup/repo-hook-settings-defaults'
import { hashOrcaHookTrustContent } from '../../../workspace-hooks/created-worktree-setup-trust'

const { loadHooksMock, runHookMock, createSetupRunnerScriptMock } = vi.hoisted(() => ({
  loadHooksMock: vi.fn((): OrcaHooks | null => null),
  runHookMock: vi.fn(
    async (): Promise<{ success: boolean; output: string; exitCode?: number }> => ({
      success: true,
      output: ''
    })
  ),
  createSetupRunnerScriptMock: vi.fn(async (..._args: unknown[]) => ({
    runnerScriptPath: '/tmp/fake-wt/setup-runner.sh',
    command: '/tmp/fake-wt/setup-runner.sh',
    shell: { family: 'posix' as const },
    cwd: '/tmp/fake-wt',
    envVars: {},
    waitForAgentStartup: false
  }))
}))

vi.mock('../../../workspace-hooks/hooks', () => ({
  loadHooksAsync: loadHooksMock,
  runHook: runHookMock
}))
vi.mock('../../../workspace-hooks/worktree-runner-script', () => ({
  createSetupRunnerScript: createSetupRunnerScriptMock,
  resolveSetupRunnerShell: vi.fn(() => ({ family: 'posix' as const })),
  resolveSetupRunnerShellAsync: vi.fn(async () => ({ family: 'posix' as const }))
}))

import {
  buildRuntimeSetupReceipt,
  prepareRuntimeLocalWorktreeSetup
} from './runtime-local-worktree-setup'
import type { RuntimeStore } from '../../construction/runtime-store-contract'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the setup-prep path under test only reads settings defaults, so an empty object satisfies the contract for this unit.
const settings = {} as unknown as ReturnType<RuntimeStore['getSettings']>
const worktreePath = '/tmp/fake-wt'

function makeRepo(
  hookSettings?: Partial<NonNullable<WorkspaceHookOwner['hookSettings']>>
): WorkspaceHookOwner {
  return {
    id: 'repo-1',
    path: '/tmp/fake-repo',
    displayName: 'repo',
    ...(hookSettings ? { hookSettings: { ...getDefaultRepoHookSettings(), ...hookSettings } } : {})
  }
}

describe('prepareRuntimeLocalWorktreeSetup', () => {
  it('warns when setup was explicitly requested but no script exists on this host', async () => {
    loadHooksMock.mockReturnValue(null)
    createSetupRunnerScriptMock.mockClear()

    const prepared = await prepareRuntimeLocalWorktreeSetup({
      request: { setupDecision: 'run' },
      repo: makeRepo(),
      worktreePath,
      settings,
      runtimeTarget: undefined,
      shouldUseSetupRunner: true
    })

    expect(prepared.warning).toBe(
      'Setup did not run: no setup script is configured for this project on this host.'
    )
    expect(prepared.hookFound).toBe(false)
    expect(prepared.shouldRunSetup).toBe(false)
    expect(createSetupRunnerScriptMock).not.toHaveBeenCalled()
  })

  it('surfaces an in-process setup hook failure as a warning instead of only logging it', async () => {
    loadHooksMock.mockReturnValue(null)
    runHookMock.mockReset()
    runHookMock.mockResolvedValue({ success: false, output: 'boom', exitCode: 3 })

    const prepared = await prepareRuntimeLocalWorktreeSetup({
      request: { setupDecision: 'run' },
      repo: makeRepo({
        commandSourcePolicy: 'local-only',
        scripts: { setup: 'exit 3', archive: '' }
      }),
      worktreePath,
      settings,
      runtimeTarget: undefined,
      shouldUseSetupRunner: false
    })

    expect(prepared.didStartInProcessSetupHook).toBe(true)
    expect(prepared.warning).toBe(`Setup did not run: the setup hook failed in ${worktreePath}.`)
    expect(runHookMock).toHaveBeenCalledTimes(1)
    expect(buildRuntimeSetupReceipt(prepared, false, null).state).toBe('failed')
  })

  it('reports a finished in-process setup hook as succeeded, not running', async () => {
    loadHooksMock.mockReturnValue(null)
    runHookMock.mockReset()
    runHookMock.mockResolvedValue({ success: true, output: '' })

    const prepared = await prepareRuntimeLocalWorktreeSetup({
      request: { setupDecision: 'run' },
      repo: makeRepo({
        commandSourcePolicy: 'local-only',
        scripts: { setup: 'true', archive: '' }
      }),
      worktreePath,
      settings,
      runtimeTarget: undefined,
      shouldUseSetupRunner: false
    })

    expect(buildRuntimeSetupReceipt(prepared, false, null).state).toBe('succeeded')
  })

  it('prepares the runner from client-shipped hook settings when this host has no local script', async () => {
    loadHooksMock.mockReturnValue(null)
    createSetupRunnerScriptMock.mockClear()

    const prepared = await prepareRuntimeLocalWorktreeSetup({
      request: {
        setupDecision: 'run',
        hookSettings: {
          scripts: { setup: 'pnpm install' },
          setupRunPolicy: 'run-by-default',
          commandSourcePolicy: 'local-only'
        }
      },
      repo: makeRepo(),
      worktreePath,
      settings,
      runtimeTarget: undefined,
      shouldUseSetupRunner: true
    })

    expect(prepared.hookFound).toBe(true)
    expect(prepared.setup).toBeDefined()
    expect(prepared.warning).toBeUndefined()
    expect(createSetupRunnerScriptMock).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'repo-1' }),
      worktreePath,
      'pnpm install',
      undefined,
      expect.anything(),
      undefined,
      undefined
    )
  })

  it.each([
    { policy: 'run-both', approved: 'pnpm install', script: 'pnpm install\nmake desktop' },
    { policy: 'shared-only', approved: 'pnpm install', script: 'pnpm install' },
    { policy: 'run-both', approved: 'something else', script: undefined },
    { policy: 'shared-only', approved: 'something else', script: undefined }
  ] as const)(
    'runs $script for a shipped $policy when "$approved" was approved',
    async ({ policy, approved, script }) => {
      loadHooksMock.mockReturnValue({ scripts: { setup: 'pnpm install' } })
      createSetupRunnerScriptMock.mockClear()

      const prepared = await prepareRuntimeLocalWorktreeSetup({
        request: {
          setupDecision: 'run',
          approvedSetupHash: hashOrcaHookTrustContent(approved),
          hookSettings: { scripts: { setup: 'make desktop' }, commandSourcePolicy: policy }
        },
        repo: makeRepo(),
        worktreePath,
        settings,
        runtimeTarget: undefined,
        shouldUseSetupRunner: true
      })

      expect(createSetupRunnerScriptMock.mock.calls.map((call) => call[2])).toEqual(
        script ? [script] : []
      )
      expect(prepared.setupTrustMismatch?.scriptContent).toBe(script ? undefined : 'pnpm install')
    }
  )

  it('never overwrites this host local setup script with a client-shipped one', async () => {
    loadHooksMock.mockReturnValue(null)
    createSetupRunnerScriptMock.mockClear()

    const prepared = await prepareRuntimeLocalWorktreeSetup({
      request: {
        setupDecision: 'run',
        hookSettings: {
          scripts: { setup: 'client-setup' },
          commandSourcePolicy: 'local-only'
        }
      },
      repo: makeRepo({
        commandSourcePolicy: 'local-only',
        scripts: { setup: 'daemon-setup', archive: '' }
      }),
      worktreePath,
      settings,
      runtimeTarget: undefined,
      shouldUseSetupRunner: true
    })

    expect(prepared.hookFound).toBe(true)
    expect(createSetupRunnerScriptMock).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'repo-1' }),
      worktreePath,
      'daemon-setup',
      undefined,
      expect.anything(),
      undefined,
      undefined
    )
  })
})

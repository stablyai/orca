import { afterEach, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { useAppStore } from '@/store/index'
import { prepareRequestForCreate } from './ephemeral-vm-worktree-creation'
import type { WorktreeCreationRequest } from './pending-worktree-creation'
import { makeVisiblePendingWorktreeCreation } from './pending-worktree-creation.test-fixture'

const approval = vi.hoisted(() => ({ skipReason: '' }))
vi.mock('@/runtime/repo-hooks/ensure-hooks-confirmed', () => ({
  ensureHooksApproved: async () => ({ decision: 'skip', skipReason: approval.skipReason })
}))

afterEach(() => {
  vi.unstubAllGlobals()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it.each(['declined', 'inspection-failed'])(
  'keeps the typed task when approving a changed VM recipe ends as %s',
  async (skipReason) => {
    approval.skipReason = skipReason
    const pending = makeVisiblePendingWorktreeCreation('creation-1')
    const request = {
      ...pending.request,
      quickPrompt: 'Add a dark theme',
      ephemeralVmRecipe: {
        recipeId: 'vm',
        sourceRepoId: 'repo',
        projectId: 'github:acme/app',
        approvedRecipeHash: 'before-the-edit'
      }
    }
    useAppStore.setState({
      pendingWorktreeCreations: { 'creation-1': { ...pending, request } }
    })
    vi.stubGlobal('window', {
      ...globalThis.window,
      api: {
        ephemeralVm: {
          provision: async () => ({
            ok: false,
            error: 'Recipe vm changed in orca.yaml and needs approval before running.',
            errorCode: 'recipeTrustMismatch',
            stderr: ''
          })
        }
      }
    })

    expect(await prepareRequestForCreate('creation-1', request)).toBeNull()

    expect(useAppStore.getState().pendingWorktreeCreations['creation-1']).toMatchObject({
      status: 'error',
      error: 'Recipe vm changed in orca.yaml and needs approval before running.',
      request: { quickPrompt: 'Add a dark theme' }
    })
  }
)

it.each([
  { chatInputHandedOff: undefined, destroyed: ['vm-1'] },
  { chatInputHandedOff: true, destroyed: [] }
])(
  'destroys the VM of a dismissed create only before its workspace exists: $destroyed',
  ({ chatInputHandedOff, destroyed }) => {
    const pending = makeVisiblePendingWorktreeCreation('creation-1')
    const request = { ...pending.request, ephemeralVmRuntimeId: 'vm-1' }
    useAppStore.setState({
      pendingWorktreeCreations: { 'creation-1': { ...pending, request, chatInputHandedOff } }
    })
    const cleaned: string[] = []
    const cleanup = async ({ runtimeId }: { runtimeId: string }) => cleaned.push(runtimeId)
    vi.stubGlobal('window', { ...globalThis.window, api: { ephemeralVm: { cleanup } } })

    useAppStore.getState().removePendingWorktreeCreation('creation-1')

    expect(cleaned).toEqual(destroyed)
  }
)

it.each([
  {
    host: 'takes a permission with the create',
    environmentId: 'env-current',
    missing: null,
    expected: {
      agentLaunchRoute: 'structured-native-chat',
      startup: undefined,
      launchInputs: {
        sessionOptions: { permissionMode: 'ask' },
        chatSessionOptions: { permissionMode: 'ask' }
      }
    }
  },
  {
    host: 'does not have the desktop copy',
    environmentId: 'env-copy',
    missing: null,
    copy: 'claude.work',
    expected: {
      agentLaunchRoute: 'terminal-tui',
      startup: { command: 'claude-work --permission-mode default' },
      launchInputs: { sessionOptions: { agentCopy: 'claude.work' } }
    }
  },
  {
    host: 'would run its own permission instead',
    environmentId: 'env-older',
    missing: 'agentSession.create.options-mode.v1',
    expected: {
      agentLaunchRoute: 'terminal-tui',
      startup: { command: 'claude --permission-mode default' }
    }
  }
])(
  'keeps the Ask permission on a new VM whose server $host',
  async ({ environmentId, missing, copy, expected }) => {
    const status = createCompatibleRuntimeStatusResponse()
    status.result.capabilities = status.result.capabilities?.filter(
      (capability) => capability !== missing && capability !== 'environment.doctor.v1'
    )
    const pending = makeVisiblePendingWorktreeCreation('creation-1')
    const request: WorktreeCreationRequest = {
      ...pending.request,
      agent: 'claude',
      agentLaunchRoute: 'terminal-tui',
      startup: {
        command: copy ? 'claude-work --permission-mode default' : 'claude --permission-mode default'
      },
      ...(copy
        ? {
            launchInputs: {
              sessionOptions: { agentCopy: copy },
              chatSessionOptions: { agentCopy: copy }
            }
          }
        : {}),
      ephemeralVmRecipe: {
        recipeId: 'vm',
        sourceRepoId: 'repo',
        projectId: 'github:acme/app',
        preferChat: true
      }
    }
    const repo = { id: 'vm-repo', path: '/app', displayName: 'app', badgeColor: '', addedAt: 1 }
    const project = { id: 'github:acme/app', displayName: 'app', badgeColor: '', sourceRepoIds: [] }
    const times = { createdAt: 1, updatedAt: 1 }
    useAppStore.setState({
      settings: {
        ...getDefaultSettings('/home/user'),
        agentDefaultSurface: 'terminal',
        agentPermissionDefault: 'ask'
      },
      pendingWorktreeCreations: { 'creation-1': { ...pending, request } },
      setupProjectExistingFolder: async ({ projectId, hostId, path }) => ({
        project: { ...project, ...times },
        repo,
        setup: {
          ...times,
          id: 'setup',
          projectId,
          hostId,
          repoId: repo.id,
          path,
          displayName: 'app',
          setupState: 'ready',
          setupMethod: 'imported-existing-folder'
        }
      })
    })
    vi.stubGlobal('window', {
      ...globalThis.window,
      api: {
        ephemeralVm: {
          provision: async () => ({
            ok: true,
            connectionType: 'orca-server',
            environment: { id: environmentId },
            runtime: { id: 'vm-1', recipeResult: { schemaVersion: 1, projectRoot: '/app' } },
            stderr: '',
            warnings: []
          })
        },
        runtimeEnvironments: {
          list: async () => [],
          call: async () => status,
          getStatus: async () => status
        }
      }
    })

    expect(await prepareRequestForCreate('creation-1', request)).toMatchObject(expected)
  }
)

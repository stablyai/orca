import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { deleteNativeChatComposerDraft } from '@/components/native-chat/drafts/native-chat-composer-draft-removal'
import { registerStructuredSelectionCatalogStore } from '@/lib/agent-session/options/structured-agent-session-selection-controller'
import type * as LaunchSurface from '@/lib/agent-session/launch/structured-agent-session-launch-surface'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { workspaceIdentityOf } from '../../../../../shared/window-ownership/window-claims'
import type {
  OwnershipWorktreeCreationLaunchPayload,
  OwnershipWorktreeCreationPreparePayload
} from '../../../../../shared/window-ownership/window-ownership-contracts'
import {
  pendingCreationChatDraftScopeKey,
  type PendingWorktreeCreation,
  type WorktreeCreationRequest
} from './pending-worktree-creation'
import { dispatchWorktreeCreationInOwnerWindow } from './worktree-creation-cross-window-launch'
import { launchCreatedWorktreeFromCrossWindowPayload } from './worktree-creation-flow-launch'

const mocks = vi.hoisted(() => ({
  dispatch: vi.fn(),
  launchAgentInWebHostTab: vi.fn(),
  askHostCreateSupport: vi.fn(),
  admitStructuredLaunchOnHost: vi.fn(),
  openProvisionalTab: vi.fn()
}))

vi.mock('@/runtime/window-ownership/window-ownership-created-elsewhere-toast', () => ({
  dispatchCreatedWorkspaceAgentLaunch: mocks.dispatch
}))

vi.mock('@/lib/agent-session/launch/new-tab/launch-agent-web-host-tab', () => ({
  launchAgentInWebHostTab: mocks.launchAgentInWebHostTab
}))

vi.mock('@/lib/agent-session/launch/structured-agent-session-host-admission', () => ({
  askHostCreateSupport: mocks.askHostCreateSupport,
  admitStructuredLaunchOnHost: mocks.admitStructuredLaunchOnHost
}))

vi.mock(
  '@/lib/agent-session/launch/structured-agent-session-launch-surface',
  async (importOriginal) => {
    const actual = await importOriginal<typeof LaunchSurface>()
    return {
      ...actual,
      openStructuredAgentSessionProvisionalTab: mocks.openProvisionalTab
    }
  }
)

const ENV_ID = 'env-paired-1'
const HOST_ID = toRuntimeExecutionHostId(ENV_ID)
const REPO_ID = 'repo-paired-1'
const WT_ID = `${REPO_ID}::/remote/repo/feature`
const TARGET = {
  workspace: workspaceIdentityOf(HOST_ID, WT_ID),
  ref: { hostId: HOST_ID, workspaceKey: WT_ID },
  ownerWindowKey: 'win-2'
}

let unregisterCatalog: (() => void) | undefined

afterEach(() => {
  unregisterCatalog?.()
  unregisterCatalog = undefined
  deleteNativeChatComposerDraft(pendingCreationChatDraftScopeKey('cw-paired-decline'))
  mocks.dispatch.mockReset()
  mocks.launchAgentInWebHostTab.mockReset()
  mocks.askHostCreateSupport.mockReset()
  mocks.admitStructuredLaunchOnHost.mockReset()
  mocks.openProvisionalTab.mockReset()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

describe('cross-window worktree creation paired-host decline', () => {
  it('requires chat for a plain-text held Send and never falls back to a terminal with stale options when a paired host declines', async () => {
    const creationId = 'cw-paired-decline'
    const request: WorktreeCreationRequest = {
      repoId: REPO_ID,
      executionHostId: HOST_ID,
      name: 'feature',
      setupDecision: 'skip',
      agent: 'claude',
      agentLaunchRoute: 'structured-native-chat',
      launchInputs: {
        sessionOptions: { permissionMode: 'full-access', model: 'sonnet' },
        chatSessionOptions: { permissionMode: 'full-access', model: 'sonnet' }
      },
      pendingFirstAgentMessageRename: false,
      note: '',
      startupPlan: null,
      quickPrompt: '',
      quickTelemetry: null
    }
    const pending: PendingWorktreeCreation = {
      creationId,
      phase: 'creating',
      status: 'creating',
      startedAt: 0,
      indeterminate: false,
      loaderVisible: true,
      request
    }
    const worktree = makeWorktree({
      id: WT_ID,
      repoId: REPO_ID,
      hostId: HOST_ID,
      path: '/remote/repo/feature'
    })

    useAppStore.setState({
      repos: [
        {
          id: REPO_ID,
          path: '/remote/repo',
          displayName: 'repo',
          badgeColor: '',
          addedAt: 0
        }
      ],
      worktreesByRepo: { [REPO_ID]: [worktree] },
      pendingWorktreeCreations: { [creationId]: pending },
      runtimeEnvironmentCatalogHydrated: true
    })
    unregisterCatalog = registerStructuredSelectionCatalogStore({
      read: () => ({ runtimeEnvironmentCatalogHydrated: true }),
      subscribe: () => () => {}
    })

    // Host declines structured chat on both admission and direct create support probes.
    mocks.admitStructuredLaunchOnHost.mockResolvedValue({
      kind: 'declined',
      reason: 'paired host declined structured chat'
    })
    mocks.askHostCreateSupport.mockResolvedValue({
      kind: 'declined',
      reason: 'paired host declined structured chat'
    })
    mocks.launchAgentInWebHostTab.mockResolvedValue({
      outcome: { status: 'created' },
      delivered: true,
      failureNotified: false
    })
    mocks.openProvisionalTab.mockImplementation(
      (tabArgs: { worktreeId: string; executionHostId: typeof HOST_ID; sessionId: string }) => {
        const tab = {
          id: `tab-${tabArgs.sessionId}`,
          entityId: tabArgs.sessionId,
          groupId: 'group-1',
          worktreeId: tabArgs.worktreeId,
          executionHostId: tabArgs.executionHostId,
          contentType: 'agent-session' as const,
          agentSessionAgent: 'claude' as const,
          label: 'Claude',
          customLabel: null,
          color: null,
          sortOrder: 0,
          createdAt: 0
        }
        useAppStore.setState((s) => ({
          unifiedTabsByWorktree: { ...s.unifiedTabsByWorktree, [WT_ID]: [tab] },
          groupsByWorktree: {
            ...s.groupsByWorktree,
            [WT_ID]: [{ id: 'group-1', worktreeId: WT_ID, activeTabId: tab.id, tabOrder: [tab.id] }]
          }
        }))
        return tab
      }
    )

    const ownerReady = Promise.withResolvers<void>()
    let launchPayload: OwnershipWorktreeCreationLaunchPayload | undefined
    mocks.dispatch.mockImplementation(
      async ({
        payload
      }: {
        payload: OwnershipWorktreeCreationPreparePayload | OwnershipWorktreeCreationLaunchPayload
      }) => {
        const cloned = structuredClone(payload)
        if (cloned.kind === 'worktree-creation-prepare') {
          await ownerReady.promise
          return { ok: true, windowKey: 'win-2' }
        }
        launchPayload = cloned
        const outcome = await launchCreatedWorktreeFromCrossWindowPayload(WT_ID, HOST_ID, cloned)
        return outcome.ok
          ? { ok: true, windowKey: 'win-2' }
          : { ok: false, code: 'launch_failed', message: outcome.message }
      }
    )

    const pendingDispatch = dispatchWorktreeCreationInOwnerWindow({
      creationId,
      request,
      result: { worktree },
      target: TARGET,
      structuredLaunch: true,
      creationHostId: HOST_ID
    })

    // User switches Full access -> Ask and Sonnet -> Opus, then sends a plain-text first message (no draft/queue/attachments).
    useAppStore.getState().updatePendingWorktreeCreation(creationId, {
      chatSessionOptions: { permissionMode: 'ask', model: 'opus' }
    })
    useAppStore.getState().updatePendingWorktreeCreation(creationId, {
      heldChatMessage: 'Run safely under ask mode'
    })

    ownerReady.resolve()
    await pendingDispatch

    // Wait for the real declined-host create support probe to run and settle before asserting no terminal fallback fired.
    await vi.waitFor(() => expect(mocks.askHostCreateSupport).toHaveBeenCalledTimes(1))
    await Promise.resolve()

    expect(launchPayload?.hasPendingChatInput).toBe(true)
    expect(launchPayload?.launchInputs?.chatSessionOptions).toEqual({
      permissionMode: 'ask',
      model: 'opus'
    })
    expect(mocks.launchAgentInWebHostTab).not.toHaveBeenCalled()
  })
})

import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import {
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import { deleteNativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-removal'
import {
  getNativeChatStagedFilePaths,
  holdNativeChatStagedInput,
  stageNativeChatDraftFile
} from '@/store/native-chat/drafts/native-chat-draft-attachment-staging'
import { structuredAgentSessionDraftScopeKey } from '@/store/native-chat/drafts/native-chat-draft-scope'
import {
  holdBrowserAttachmentFiles,
  readBrowserAttachmentFile,
  releaseBrowserAttachmentFiles
} from '@/lib/files/drop/browser-attachment-files'
import type {
  OwnershipWorktreeCreationLaunchPayload,
  OwnershipWorktreeCreationPreparePayload
} from '#shared/window-ownership/window-ownership-contracts'
import { workspaceIdentityOf } from '#shared/window-ownership/window-claims'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import {
  pendingCreationChatDraftScopeKey,
  type PendingWorktreeCreation,
  type WorktreeCreationRequest
} from './pending-worktree-creation'
import { crossWindowHandoffStagingScopeKey } from './worktree-creation-cross-window-input-sync'
import { executeWorktreeCreation } from './worktree-creation-flow-execute'
import { dispatchWorktreeCreationInOwnerWindow } from './worktree-creation-cross-window-launch'
import { launchCreatedWorktreeFromCrossWindowPayload } from './worktree-creation-flow-launch'

type CapturedPlan = {
  prompt?: string
  promptDelivery?: 'draft' | 'auto-submit'
  requestedSurface?: 'chat' | 'terminal'
  launchOptions?: Readonly<Record<string, string>>
  chatLaunchOptions?: Readonly<Record<string, string>>
  promptAttachments?: readonly { path: string; connectionId?: string }[]
  promptSkills?: readonly { name: string; path: string }[]
}

const mocks = vi.hoisted(() => ({
  dispatch: vi.fn(),
  provisionalLaunch: vi.fn()
}))

vi.mock('@/runtime/window-ownership/window-ownership-created-elsewhere-toast', () => ({
  dispatchCreatedWorkspaceAgentLaunch: mocks.dispatch,
  resolveCreatedWorkspaceOtherOwner: () => TARGET
}))

vi.mock('@/lib/agent-session/structured-agent-session-provisional-tab', () => ({
  beginStructuredAgentSessionProvisionalLaunch: mocks.provisionalLaunch
}))

const REPO_ID = 'repo-1'
const WT_ID = 'repo-1::/repo/feature'
const TARGET = {
  workspace: workspaceIdentityOf('local', WT_ID),
  ref: { hostId: 'local' as const, workspaceKey: WT_ID },
  ownerWindowKey: 'win-2'
}

function makeRequest(overrides: Partial<WorktreeCreationRequest> = {}): WorktreeCreationRequest {
  return {
    repoId: REPO_ID,
    name: 'feature',
    setupDecision: 'skip',
    agent: 'claude',
    agentLaunchRoute: 'structured-native-chat',
    pendingFirstAgentMessageRename: false,
    note: '',
    startupPlan: null,
    quickPrompt: '',
    quickTelemetry: null,
    ...overrides
  }
}

function makePending(
  creationId: string,
  request: WorktreeCreationRequest,
  overrides: Partial<PendingWorktreeCreation> = {}
): PendingWorktreeCreation {
  return {
    creationId,
    phase: 'creating',
    status: 'creating',
    startedAt: 0,
    indeterminate: false,
    loaderVisible: true,
    request,
    ...overrides
  }
}

function installOwnerWindowTabStub(args: {
  sessionId: string
  tabId: string
  onPlan: (plan: CapturedPlan) => void
  firstMessageDelivered?: Promise<{ delivered: boolean }>
}): void {
  mocks.provisionalLaunch.mockImplementation(
    (launchArgs: { plan: CapturedPlan; onTabOpenSettled?: (tabId: string | null) => void }) => {
      args.onPlan(launchArgs.plan)
      const tab: Tab = {
        id: args.tabId,
        entityId: args.sessionId,
        groupId: 'group-1',
        worktreeId: WT_ID,
        executionHostId: 'local',
        contentType: 'agent-session',
        agentSessionAgent: 'claude',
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
      queueMicrotask(() => launchArgs.onTabOpenSettled?.(tab.id))
      return {
        tab,
        cancel: () => {},
        settlement: Promise.resolve({ kind: 'structured', sessionId: args.sessionId }),
        ...(args.firstMessageDelivered ? { promptDeliveryResult: args.firstMessageDelivered } : {})
      }
    }
  )
}

function installTwoWindowDispatchMock(
  options: {
    onPreparePayload?: (payload: OwnershipWorktreeCreationPreparePayload) => void
    onLaunchPayload?: (payload: OwnershipWorktreeCreationLaunchPayload) => void
    beforeOwnerReady?: () => Promise<void> | void
  } = {}
): void {
  mocks.dispatch.mockImplementation(
    async ({
      payload
    }: {
      payload: OwnershipWorktreeCreationPreparePayload | OwnershipWorktreeCreationLaunchPayload
    }) => {
      const cloned = structuredClone(payload)
      if (cloned.kind === 'worktree-creation-prepare') {
        options.onPreparePayload?.(cloned)
        await options.beforeOwnerReady?.()
        return { ok: true, windowKey: 'win-2' }
      }
      options.onLaunchPayload?.(cloned)
      const outcome = await launchCreatedWorktreeFromCrossWindowPayload(WT_ID, 'local', cloned)
      return outcome.ok
        ? { ok: true, windowKey: 'win-2' }
        : { ok: false, code: 'launch_failed', message: outcome.message }
    }
  )
}

function seedWorktreeStore(pending?: PendingWorktreeCreation): void {
  useAppStore.setState({
    repos: [{ id: REPO_ID, path: '/repo', displayName: 'repo', badgeColor: '', addedAt: 0 }],
    worktreesByRepo: {
      [REPO_ID]: [makeWorktree({ id: WT_ID, repoId: REPO_ID, path: '/repo/feature' })]
    },
    ...(pending ? { pendingWorktreeCreations: { [pending.creationId]: pending } } : {})
  })
}

const scopesToClean = new Set<string>()

afterEach(() => {
  for (const scope of scopesToClean) {
    deleteNativeChatComposerDraft(scope)
  }
  scopesToClean.clear()
  mocks.dispatch.mockReset()
  mocks.provisionalLaunch.mockReset()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

describe('cross-window worktree creation native chat handoff', () => {
  it.each([
    { outcome: 'hands the chat over without Setup', launches: 1 },
    { outcome: 'starts no chat and keeps the VM once cancelled', cancelled: true, launches: 0 },
    { outcome: 'starts no chat in a deleted workspace', deletion: 'done', launches: 0 },
    { outcome: 'keeps the chat of a refused delete', deletion: 'refused', launches: 1 }
  ])('waits for Setup to end, then $outcome', async ({ cancelled, deletion, launches }) => {
    const creationId = 'cw-waits-for-setup'
    const request = makeRequest({
      executionHostId: 'local',
      quickPrompt: 'Read the config',
      ephemeralVmRuntimeId: 'vm-1'
    })
    const payloads: OwnershipWorktreeCreationLaunchPayload[] = []
    const setupEnd = Promise.withResolvers<{ started: boolean }>()
    const runSetupBeforeChat = vi.fn(() => setupEnd.promise)
    const destroyVm = vi.fn(async () => undefined)
    vi.stubGlobal('window', {
      api: {
        worktrees: { runSetupBeforeChat },
        ephemeralVm: { attachWorkspace: async () => undefined, cleanup: destroyVm }
      }
    })
    onTestFinished(() => void vi.unstubAllGlobals())
    seedWorktreeStore(makePending(creationId, request))
    useAppStore.setState({
      createWorktree: async () => ({
        worktree: makeWorktree({ id: WT_ID, repoId: REPO_ID, path: '/repo/feature' }),
        setup: { runnerScriptPath: '/repo/setup.sh', envVars: {}, waitForAgentStartup: true }
      })
    })
    installTwoWindowDispatchMock({ onLaunchPayload: (payload) => payloads.push(payload) })
    installOwnerWindowTabStub({ sessionId: 'session-1', tabId: 'chat-1', onPlan: () => {} })

    const creation = executeWorktreeCreation(creationId, request)
    await vi.waitFor(() => expect(runSetupBeforeChat).toHaveBeenCalledOnce())
    expect(mocks.dispatch).not.toHaveBeenCalled()
    if (cancelled) {
      useAppStore.getState().removePendingWorktreeCreation(creationId)
    }
    if (deletion) {
      useAppStore.getState().markWorktreesDeleting([{ id: WT_ID, hostId: 'local' }])
    }
    setupEnd.resolve({ started: true })
    if (deletion) {
      await new Promise((resolve) => setImmediate(resolve))
      expect(mocks.dispatch).not.toHaveBeenCalled()
      useAppStore.setState({
        deleteStateByWorktreeId: {},
        ...(deletion === 'done' ? { worktreesByRepo: { [REPO_ID]: [] } } : {})
      })
    }
    await creation

    expect(payloads.map(({ setup }) => setup)).toEqual(Array(launches).fill(undefined))
    expect(useAppStore.getState().pendingWorktreeCreations).toEqual({})
    expect(destroyVm).not.toHaveBeenCalled()
  })

  it('detaches owner-private staged files on failure without touching creator drafts or browser files', async () => {
    const creationId = 'cw-failed-cleanup'
    const sourceScope = pendingCreationChatDraftScopeKey(creationId)
    const handoffScope = crossWindowHandoffStagingScopeKey(creationId)
    scopesToClean.add(sourceScope)
    const [token] = holdBrowserAttachmentFiles([
      new File(['png'], 'fail.png', { type: 'image/png' })
    ])

    try {
      seedWorktreeStore()
      updateNativeChatComposerDraft(sourceScope, { text: 'creator still owns this' }, 'immediate')
      mocks.provisionalLaunch.mockReturnValue(null)
      const outcome = await launchCreatedWorktreeFromCrossWindowPayload(WT_ID, 'local', {
        kind: 'worktree-creation',
        creationId,
        repoId: REPO_ID,
        agent: 'claude',
        agentLaunchRoute: 'structured-native-chat',
        structuredLaunch: true,
        quickPrompt: 'First message',
        promptDelivery: 'auto-submit',
        heldChatAttachments: [{ id: 'fail-img', path: token }],
        stagedAttachmentPaths: [token]
      })

      expect(outcome.ok).toBe(false)
      expect(getNativeChatStagedFilePaths(handoffScope)).toEqual([])
      expect(readBrowserAttachmentFile(token)).not.toBeNull()
      expect(readNativeChatComposerDraft(sourceScope).text).toBe('creator still owns this')
    } finally {
      releaseBrowserAttachmentFiles([token])
    }
  })

  it('delivers late queued text and image follow-ups together in the opening turn', async () => {
    const creationId = 'cw-late-queued-followup'
    const sessionId = 'session-late-queued-followup'
    const sourceScope = pendingCreationChatDraftScopeKey(creationId)
    const destScope = structuredAgentSessionDraftScopeKey(sessionId)
    scopesToClean.add(sourceScope)
    scopesToClean.add(destScope)

    const request = makeRequest()
    seedWorktreeStore(
      makePending(creationId, request, {
        heldChatMessage: 'First message',
        queuedChatMessages: [{ id: 'q1', text: 'Early queued follow-up' }]
      })
    )
    updateNativeChatComposerDraft(sourceScope, { text: 'Drafting q2' }, 'immediate')

    const ownerReady = Promise.withResolvers<void>()
    const firstDelivered = Promise.withResolvers<{ delivered: boolean }>()
    let capturedPlan: CapturedPlan | undefined
    installOwnerWindowTabStub({
      sessionId,
      tabId: 'tab-late-queued-followup',
      onPlan: (plan) => {
        capturedPlan = plan
      },
      firstMessageDelivered: firstDelivered.promise
    })
    installTwoWindowDispatchMock({
      beforeOwnerReady: () => ownerReady.promise
    })

    const pendingDispatch = dispatchWorktreeCreationInOwnerWindow({
      creationId,
      request,
      result: { worktree: makeWorktree({ id: WT_ID, repoId: REPO_ID, path: '/repo/feature' }) },
      target: TARGET,
      structuredLaunch: true,
      creationHostId: 'local'
    })

    stageNativeChatDraftFile(sourceScope, '/tmp/q2.png')
    holdNativeChatStagedInput(
      sourceScope,
      { text: 'Queued after handoff', attachments: [{ path: '/tmp/q2.png' }] },
      { keepEarlier: true }
    )
    useAppStore.getState().updatePendingWorktreeCreation(creationId, {
      queuedChatMessages: [
        { id: 'q1', text: 'Early queued follow-up' },
        {
          id: 'q2',
          text: 'Queued after handoff',
          attachments: [{ id: 'q2-img', path: '/tmp/q2.png' }]
        },
        {
          id: 'q3',
          text: '',
          attachments: [{ id: 'q3-img', path: '/tmp/q3-only.png' }]
        }
      ]
    })
    stageNativeChatDraftFile(sourceScope, '/tmp/q3-only.png')
    holdNativeChatStagedInput(
      sourceScope,
      { text: '', attachments: [{ path: '/tmp/q3-only.png' }] },
      { keepEarlier: true }
    )
    updateNativeChatComposerDraft(sourceScope, { text: 'Trailing after q3' }, 'immediate')

    ownerReady.resolve()
    await pendingDispatch

    expect(capturedPlan?.prompt).toBe(
      'First message\n\nEarly queued follow-up\n\nQueued after handoff'
    )
    expect(capturedPlan?.promptAttachments?.map(({ path }) => path)).toEqual([
      '/tmp/q2.png',
      '/tmp/q3-only.png'
    ])
    expect(readNativeChatComposerDraft(destScope).text).toBe('Trailing after q3')
    const scope = crossWindowHandoffStagingScopeKey(creationId)
    expect(getNativeChatStagedFilePaths(scope)).toEqual(['/tmp/q2.png', '/tmp/q3-only.png'])
    firstDelivered.resolve({ delivered: true })
    await firstDelivered.promise
    expect(getNativeChatStagedFilePaths(scope)).toEqual([])
  })
})

import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { deleteNativeChatComposerDraft } from '@/components/native-chat/drafts/native-chat-composer-draft-removal'
import { structuredAgentSessionDraftScopeKey } from '@/components/native-chat/drafts/native-chat-draft-scope'
import type {
  OwnershipWorktreeCreationLaunchPayload,
  OwnershipWorktreeCreationPreparePayload
} from '../../../../../shared/window-ownership/window-ownership-contracts'
import { workspaceIdentityOf } from '../../../../../shared/window-ownership/window-claims'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import {
  pendingCreationChatDraftScopeKey,
  type PendingWorktreeCreation,
  type WorktreeCreationRequest
} from './pending-worktree-creation'
import { projectPendingStructuredWorktreeRequest } from './pending-worktree-structured-request'
import { resolveStructuredSessionHandoffSource } from './worktree-creation-cross-window-input-sync'
import { dispatchWorktreeCreationInOwnerWindow } from './worktree-creation-cross-window-launch'
import { launchCreatedWorktreeFromCrossWindowPayload } from './worktree-creation-flow-launch'

type CapturedPlan = {
  agent?: string
  prompt?: string
  promptDelivery?: 'draft' | 'auto-submit'
  launchOptions?: Readonly<Record<string, string>>
  chatLaunchOptions?: Readonly<Record<string, string>>
}

const mocks = vi.hoisted(() => ({
  dispatch: vi.fn(),
  provisionalLaunch: vi.fn(),
  sendQueued: vi.fn(),
  hostSupports: vi.fn(async () => true)
}))

vi.mock('@/runtime/window-ownership/window-ownership-created-elsewhere-toast', () => ({
  dispatchCreatedWorkspaceAgentLaunch: mocks.dispatch
}))

vi.mock('@/lib/agent-session/structured-agent-session-provisional-tab', () => ({
  beginStructuredAgentSessionProvisionalLaunch: mocks.provisionalLaunch
}))

vi.mock(
  '@/components/native-chat/session/structured/delivery/structured-agent-session-message-sender',
  () => ({ sendStructuredAgentSessionMessage: mocks.sendQueued })
)

vi.mock('@/runtime/native-chat/host-capabilities/structured-agent-session-host-support', () => ({
  structuredAgentSessionHostSupports: mocks.hostSupports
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
        settlement: Promise.resolve({ kind: 'chat' })
      }
    }
  )
}

function installTwoWindowDispatchMock(
  options: {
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

function seedWorktreeStore(pending: PendingWorktreeCreation): void {
  useAppStore.setState({
    repos: [{ id: REPO_ID, path: '/repo', displayName: 'repo', badgeColor: '', addedAt: 0 }],
    worktreesByRepo: {
      [REPO_ID]: [makeWorktree({ id: WT_ID, repoId: REPO_ID, path: '/repo/feature' })]
    },
    pendingWorktreeCreations: { [pending.creationId]: pending }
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
  mocks.sendQueued.mockReset()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

describe('cross-window worktree creation final launch options', () => {
  it('uses the final permission mode when changed after handoff starts before Send', async () => {
    const creationId = 'cw-late-permission-mode'
    const sessionId = 'session-late-permission-mode'
    scopesToClean.add(pendingCreationChatDraftScopeKey(creationId))
    scopesToClean.add(structuredAgentSessionDraftScopeKey(sessionId))

    const request = makeRequest({
      launchInputs: {
        sessionOptions: { permissionMode: 'full-access', model: 'sonnet' },
        chatSessionOptions: { permissionMode: 'full-access', model: 'sonnet' }
      }
    })
    seedWorktreeStore(makePending(creationId, request))

    const ownerReady = Promise.withResolvers<void>()
    let capturedPlan: CapturedPlan | undefined
    let launchPayload: OwnershipWorktreeCreationLaunchPayload | undefined
    let pendingRetiredBeforeLaunch = false
    installOwnerWindowTabStub({
      sessionId,
      tabId: 'tab-late-permission-mode',
      onPlan: (plan) => {
        capturedPlan = plan
      }
    })
    installTwoWindowDispatchMock({
      beforeOwnerReady: () => ownerReady.promise,
      onLaunchPayload: (payload) => {
        launchPayload = payload
        pendingRetiredBeforeLaunch = !useAppStore.getState().pendingWorktreeCreations[creationId]
      }
    })

    const pendingDispatch = dispatchWorktreeCreationInOwnerWindow({
      creationId,
      request,
      result: { worktree: makeWorktree({ id: WT_ID, repoId: REPO_ID, path: '/repo/feature' }) },
      target: TARGET,
      structuredLaunch: true,
      creationHostId: 'local'
    })

    expect(mocks.provisionalLaunch).not.toHaveBeenCalled()
    expect(useAppStore.getState().pendingWorktreeCreations[creationId]?.chatInputHandedOff).toBe(
      undefined
    )

    useAppStore.getState().updatePendingWorktreeCreation(creationId, {
      chatSessionOptions: { permissionMode: 'ask' }
    })
    useAppStore.getState().updatePendingWorktreeCreation(creationId, {
      heldChatMessage: 'Run safely under ask mode'
    })

    ownerReady.resolve()
    await pendingDispatch

    expect(pendingRetiredBeforeLaunch).toBe(true)
    expect(mocks.provisionalLaunch).toHaveBeenCalledTimes(1)
    expect(launchPayload?.launchInputs?.chatSessionOptions).toEqual({
      permissionMode: 'ask',
      model: 'sonnet'
    })
    expect(capturedPlan?.chatLaunchOptions).toEqual({
      permissionMode: 'ask',
      model: 'sonnet'
    })
    expect(capturedPlan?.prompt).toBe('Run safely under ask mode')
    expect(capturedPlan?.promptDelivery).toBe('auto-submit')
    expect(mocks.sendQueued).not.toHaveBeenCalled()
  })

  it('uses the final model when changed after handoff starts before Send', async () => {
    const creationId = 'cw-late-model-change'
    const sessionId = 'session-late-model-change'
    scopesToClean.add(pendingCreationChatDraftScopeKey(creationId))
    scopesToClean.add(structuredAgentSessionDraftScopeKey(sessionId))

    const request = makeRequest({
      launchInputs: {
        sessionOptions: { permissionMode: 'full-access', model: 'sonnet' },
        chatSessionOptions: { permissionMode: 'full-access', model: 'sonnet' }
      }
    })
    seedWorktreeStore(makePending(creationId, request))

    const ownerReady = Promise.withResolvers<void>()
    let capturedPlan: CapturedPlan | undefined
    installOwnerWindowTabStub({
      sessionId,
      tabId: 'tab-late-model-change',
      onPlan: (plan) => {
        capturedPlan = plan
      }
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

    expect(mocks.provisionalLaunch).not.toHaveBeenCalled()

    useAppStore.getState().updatePendingWorktreeCreation(creationId, {
      chatSessionOptions: { model: 'opus' }
    })
    useAppStore.getState().updatePendingWorktreeCreation(creationId, {
      chatSessionOptions: { permissionMode: 'ask' }
    })
    useAppStore.getState().updatePendingWorktreeCreation(creationId, {
      heldChatMessage: 'Answer with Opus under ask mode'
    })

    ownerReady.resolve()
    await pendingDispatch

    expect(mocks.provisionalLaunch).toHaveBeenCalledTimes(1)
    expect(capturedPlan?.chatLaunchOptions).toEqual({
      permissionMode: 'ask',
      model: 'opus'
    })
    expect(capturedPlan?.prompt).toBe('Answer with Opus under ask mode')
    expect(capturedPlan?.promptDelivery).toBe('auto-submit')
    expect(mocks.sendQueued).not.toHaveBeenCalled()
  })

  it('uses final mode and model even when a first message was already held before handoff started', async () => {
    const creationId = 'cw-held-then-late-options'
    const sessionId = 'session-held-then-late-options'
    scopesToClean.add(pendingCreationChatDraftScopeKey(creationId))
    scopesToClean.add(structuredAgentSessionDraftScopeKey(sessionId))

    const request = makeRequest({
      launchInputs: {
        chatSessionOptions: { permissionMode: 'full-access', model: 'sonnet' }
      }
    })
    seedWorktreeStore(
      makePending(creationId, request, {
        heldChatMessage: 'Sent before worktree finished'
      })
    )

    const ownerReady = Promise.withResolvers<void>()
    let capturedPlan: CapturedPlan | undefined
    installOwnerWindowTabStub({
      sessionId,
      tabId: 'tab-held-then-late-options',
      onPlan: (plan) => {
        capturedPlan = plan
      }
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

    expect(mocks.provisionalLaunch).not.toHaveBeenCalled()

    useAppStore.getState().updatePendingWorktreeCreation(creationId, {
      chatSessionOptions: { permissionMode: 'ask', model: 'opus' }
    })

    ownerReady.resolve()
    await pendingDispatch

    expect(mocks.provisionalLaunch).toHaveBeenCalledTimes(1)
    expect(capturedPlan?.chatLaunchOptions).toEqual({
      permissionMode: 'ask',
      model: 'opus'
    })
    expect(capturedPlan?.prompt).toBe('Sent before worktree finished')
    expect(capturedPlan?.promptDelivery).toBe('auto-submit')
  })

  it('preserves initial launch options unchanged when the user makes no changes during handoff', async () => {
    const creationId = 'cw-unchanged-options'
    const sessionId = 'session-unchanged-options'
    scopesToClean.add(pendingCreationChatDraftScopeKey(creationId))
    scopesToClean.add(structuredAgentSessionDraftScopeKey(sessionId))

    const request = makeRequest({
      launchInputs: {
        sessionOptions: { permissionMode: 'full-access', model: 'sonnet' },
        chatSessionOptions: { permissionMode: 'full-access', model: 'sonnet' }
      }
    })
    seedWorktreeStore(
      makePending(creationId, request, {
        heldChatMessage: 'Normal launch prompt'
      })
    )

    let capturedPlan: CapturedPlan | undefined
    installOwnerWindowTabStub({
      sessionId,
      tabId: 'tab-unchanged-options',
      onPlan: (plan) => {
        capturedPlan = plan
      }
    })
    installTwoWindowDispatchMock()

    await dispatchWorktreeCreationInOwnerWindow({
      creationId,
      request,
      result: { worktree: makeWorktree({ id: WT_ID, repoId: REPO_ID, path: '/repo/feature' }) },
      target: TARGET,
      structuredLaunch: true,
      creationHostId: 'local'
    })

    expect(mocks.provisionalLaunch).toHaveBeenCalledTimes(1)
    expect(capturedPlan?.chatLaunchOptions).toEqual({
      permissionMode: 'full-access',
      model: 'sonnet'
    })
    expect(capturedPlan?.prompt).toBe('Normal launch prompt')
    expect(capturedPlan?.promptDelivery).toBe('auto-submit')
  })

  it('does not launch an owner session if the user cancels while waiting for owner readiness', async () => {
    const creationId = 'cw-cancelled-during-prepare'
    const request = makeRequest()
    seedWorktreeStore(makePending(creationId, request))

    const ownerReady = Promise.withResolvers<void>()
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

    useAppStore.getState().removePendingWorktreeCreation(creationId, { cleanupVm: false })
    ownerReady.resolve()
    await pendingDispatch

    expect(mocks.provisionalLaunch).not.toHaveBeenCalled()
  })

  it('projects a late harness pick over a stale prepared request with zero leaked options and agent-correct terminal fallback', async () => {
    const creationId = 'cw-late-harness-switch'
    const sessionId = 'session-late-harness-switch'
    const legacy = vi.fn(
      (
        _prompt?: string,
        _delivery?: 'draft' | 'auto-submit',
        overrides?: {
          agent?: TuiAgent | null
          launchInputs?: WorktreeCreationRequest['launchInputs']
        }
      ) => {
        const targetAgent: TuiAgent = overrides?.agent ?? 'claude'
        const startupPlan: NonNullable<WorktreeCreationRequest['startupPlan']> = {
          agent: targetAgent,
          launchCommand: `${targetAgent} --run`,
          expectedProcess: targetAgent,
          followupPrompt: null,
          launchConfig: { agentArgs: '', agentEnv: {} },
          ...(overrides?.launchInputs?.sessionOptions
            ? { sessionOptions: overrides.launchInputs.sessionOptions }
            : {})
        }
        return { startupPlan, backendStartup: undefined }
      }
    )
    const initialStartupPlan: NonNullable<WorktreeCreationRequest['startupPlan']> = {
      agent: 'claude',
      launchCommand: 'claude --claude-only',
      expectedProcess: 'claude',
      followupPrompt: null,
      launchConfig: { agentArgs: '--claude-only', agentEnv: {} }
    }
    const request = makeRequest({
      agent: 'claude',
      launchInputs: {
        agentArgs: '--claude-only',
        sessionOptions: { model: 'opus', permissionMode: 'full-access' },
        chatSessionOptions: { model: 'opus' }
      },
      legacyLaunchInputs: { agentArgs: '--claude-only' },
      startupPlan: initialStartupPlan,
      creationStartup: { legacy, sessionOptions: { model: 'opus' } },
      quickTelemetry: {
        agent_kind: 'claude-code',
        launch_source: 'new_workspace_composer',
        request_kind: 'new'
      }
    })
    seedWorktreeStore(
      makePending(creationId, request, {
        heldChatMessage: 'First message during checkout',
        queuedChatMessages: [{ id: 'q-1', text: 'Follow-up during checkout' }]
      })
    )

    let capturedPlan: CapturedPlan | undefined
    let capturedDeclinedArgs: string | undefined
    let capturedPayload: OwnershipWorktreeCreationLaunchPayload | undefined
    installOwnerWindowTabStub({
      sessionId,
      tabId: 'tab-late-harness-switch',
      onPlan: (plan) => {
        capturedPlan = plan
      }
    })
    const origProvisional = mocks.provisionalLaunch.getMockImplementation()
    mocks.provisionalLaunch.mockImplementation((args) => {
      capturedDeclinedArgs = args.declinedTerminal?.agentArgs
      return origProvisional ? origProvisional(args) : null
    })

    const ownerReady = Promise.withResolvers<void>()
    installTwoWindowDispatchMock({
      beforeOwnerReady: () => ownerReady.promise,
      onLaunchPayload: (payload) => {
        capturedPayload = payload
      }
    })

    const pendingDispatch = dispatchWorktreeCreationInOwnerWindow({
      creationId,
      request,
      result: { worktree: makeWorktree({ id: WT_ID, repoId: REPO_ID, path: '/repo/feature' }) },
      target: TARGET,
      structuredLaunch: true,
      creationHostId: 'local'
    })

    // Simulate a late agent pick followed by a stale hook-preparation request replacement.
    useAppStore.getState().updatePendingWorktreeCreation(creationId, {
      chatLaunchPick: { agent: 'codex', options: { model: 'gpt-6.3-astra', effort: 'high' } }
    })
    useAppStore.getState().updatePendingWorktreeCreation(creationId, {
      request: { ...request, setupDecision: 'run' }
    })
    ownerReady.resolve()
    await pendingDispatch

    expect(capturedPayload?.agent).toBe('codex')
    expect(capturedPayload?.launchInputs).toEqual({
      chatSessionOptions: { model: 'gpt-6.3-astra', effort: 'high' },
      sessionOptions: { model: 'gpt-6.3-astra', effort: 'high' }
    })
    expect(capturedPayload?.launchInputs?.agentArgs).toBeUndefined()
    expect(capturedPayload?.startupPlan?.launchCommand).toBe('codex --run')
    expect(capturedPayload?.quickTelemetry?.agent_kind).toBe('codex')
    expect(capturedPlan?.agent).toBe('codex')
    expect(capturedPlan?.chatLaunchOptions).toEqual({ model: 'gpt-6.3-astra', effort: 'high' })
    expect(capturedPlan?.launchOptions).toEqual({ model: 'gpt-6.3-astra', effort: 'high' })
    expect(capturedDeclinedArgs).toBeUndefined()
    expect(capturedPlan?.prompt).toBe('First message during checkout')
    expect(mocks.sendQueued).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId, text: 'Follow-up during checkout' })
    )
  })

  it('preserves lazy terminal fallback and updates local queuedSource agent when projecting a switched request', () => {
    const creationId = 'sw-lazy-harness-switch'
    const legacy = vi.fn(() => ({ startupPlan: null, backendStartup: undefined }))
    const request = makeRequest({
      agent: 'claude',
      launchInputs: {
        agentArgs: '--claude-only',
        sessionOptions: { model: 'opus' }
      },
      legacyLaunchInputs: { agentArgs: '--claude-only' },
      startupPlan: null,
      creationStartup: { legacy, sessionOptions: { model: 'opus' } }
    })
    const pending = makePending(creationId, request, {
      chatLaunchPick: { agent: 'codex', options: { model: 'gpt-6.3-astra' } },
      queuedChatMessages: [{ id: 'q-local', text: 'Local queued message' }]
    })

    const projected = projectPendingStructuredWorktreeRequest(pending, request)
    expect(legacy).not.toHaveBeenCalled()
    expect(projected.agent).toBe('codex')
    expect(projected.launchInputs).toEqual({
      chatSessionOptions: { model: 'gpt-6.3-astra' },
      sessionOptions: { model: 'gpt-6.3-astra' }
    })
    expect(projected.launchInputs?.agentArgs).toBeUndefined()
    expect(projected.legacyLaunchInputs).toBeUndefined()

    projected.creationStartup?.legacy()
    expect(legacy).toHaveBeenCalledWith(undefined, undefined, {
      agent: 'codex',
      launchInputs: { sessionOptions: { model: 'gpt-6.3-astra' } }
    })

    const { queuedSource } = resolveStructuredSessionHandoffSource(
      creationId,
      projected.agent!,
      undefined,
      pending
    )
    expect(queuedSource?.request?.agent).toBe('codex')
  })
})

import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import {
  readNativeChatComposerDraft,
  subscribeToNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '@/components/native-chat/drafts/native-chat-composer-draft-store'
import { deleteNativeChatComposerDraft } from '@/components/native-chat/drafts/native-chat-composer-draft-removal'
import {
  getNativeChatStagedFilePaths,
  holdNativeChatStagedInput,
  stageNativeChatDraftFile
} from '@/components/native-chat/drafts/native-chat-draft-attachment-staging'
import { structuredAgentSessionDraftScopeKey } from '@/components/native-chat/drafts/native-chat-draft-scope'
import {
  holdBrowserAttachmentFiles,
  readBrowserAttachmentFile,
  releaseBrowserAttachmentFiles
} from '@/lib/files/drop/browser-attachment-files'
import type {
  OwnershipWorktreeCreationInputSyncPayload,
  OwnershipWorktreeCreationLaunchPayload
} from '../../../../../shared/window-ownership/window-ownership-contracts'
import { workspaceIdentityOf } from '../../../../../shared/window-ownership/window-claims'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import {
  pendingCreationChatDraftScopeKey,
  type PendingWorktreeCreation,
  type WorktreeCreationRequest
} from './pending-worktree-creation'
import {
  applyCrossWindowWorktreeChatInputSync,
  clearCrossWindowWorktreeChatHandoffSessionsForTests,
  crossWindowHandoffStagingScopeKey
} from './worktree-creation-cross-window-input-sync'
import { dispatchWorktreeCreationInOwnerWindow } from './worktree-creation-cross-window-launch'
import { launchCreatedWorktreeFromCrossWindowPayload } from './worktree-creation-flow-launch'

type CapturedPlan = {
  prompt?: string
  promptDelivery?: 'draft' | 'auto-submit'
  requestedSurface?: 'chat' | 'terminal'
  promptAttachments?: readonly { path: string; connectionId?: string }[]
  promptSkills?: readonly { name: string; path: string }[]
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
        settlement: Promise.resolve({ kind: 'chat' }),
        ...(args.firstMessageDelivered ? { promptDeliveryResult: args.firstMessageDelivered } : {})
      }
    }
  )
}

function installTwoWindowDispatchMock(
  options: {
    onInitialPayload?: (payload: OwnershipWorktreeCreationLaunchPayload) => void
    onSyncPayload?: (payload: OwnershipWorktreeCreationInputSyncPayload) => void
    beforeOwnerLaunch?: () => Promise<void> | void
  } = {}
): void {
  mocks.dispatch.mockImplementation(
    async ({
      payload
    }: {
      payload: OwnershipWorktreeCreationLaunchPayload | OwnershipWorktreeCreationInputSyncPayload
    }) => {
      const cloned = structuredClone(payload)
      if (cloned.kind === 'worktree-creation-input-sync') {
        options.onSyncPayload?.(cloned)
        const outcome = applyCrossWindowWorktreeChatInputSync(cloned)
        return outcome.ok ? { ok: true, windowKey: 'win-2' } : { ok: false, code: 'launch_failed' }
      }
      options.onInitialPayload?.(cloned)
      await options.beforeOwnerLaunch?.()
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
  clearCrossWindowWorktreeChatHandoffSessionsForTests()
  mocks.dispatch.mockReset()
  mocks.provisionalLaunch.mockReset()
  mocks.sendQueued.mockReset()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

describe('cross-window worktree creation native chat handoff', () => {
  it('hands off unsent typed composer text and seeded drafts in one final snapshot without submitting', async () => {
    const creationId = 'cw-unsent-typed'
    const sessionId = 'session-unsent-typed'
    const sourceScope = pendingCreationChatDraftScopeKey(creationId)
    const destScope = structuredAgentSessionDraftScopeKey(sessionId)
    scopesToClean.add(sourceScope)
    scopesToClean.add(destScope)

    const request = makeRequest({
      launchDraftPrompt: 'Investigate STA-27710',
      promptDelivery: 'draft'
    })
    seedWorktreeStore(makePending(creationId, request))
    updateNativeChatComposerDraft(
      sourceScope,
      { text: 'still typing, do not send', images: [{ id: 'img-1', path: '/tmp/shot.png' }] },
      'immediate'
    )

    let sentPayload: OwnershipWorktreeCreationLaunchPayload | undefined
    let syncPayload: OwnershipWorktreeCreationInputSyncPayload | undefined
    let pendingRetiredBeforeSync = false
    let capturedPlan: CapturedPlan | undefined
    installOwnerWindowTabStub({
      sessionId,
      tabId: 'tab-unsent-typed',
      onPlan: (plan) => {
        capturedPlan = plan
      }
    })
    installTwoWindowDispatchMock({
      onInitialPayload: (payload) => {
        sentPayload = payload
      },
      onSyncPayload: (payload) => {
        syncPayload = payload
        pendingRetiredBeforeSync = !useAppStore.getState().pendingWorktreeCreations[creationId]
      }
    })

    await dispatchWorktreeCreationInOwnerWindow({
      creationId,
      request,
      result: { worktree: makeWorktree({ id: WT_ID, repoId: REPO_ID, path: '/repo/feature' }) },
      target: TARGET,
      structuredLaunch: true,
      creationHostId: 'local'
    })

    expect(sentPayload?.quickPrompt).toBe('')
    expect(sentPayload?.launchDraftPrompt).toBeUndefined()
    expect(sentPayload?.hasPendingChatInput).toBe(true)
    expect(syncPayload?.composerDraft).toEqual({
      text: 'still typing, do not send',
      images: [{ id: 'img-1', path: '/tmp/shot.png' }]
    })
    expect(pendingRetiredBeforeSync).toBe(true)
    expect(capturedPlan?.prompt).toBe('')
    expect(capturedPlan?.requestedSurface).toBe('chat')
    expect(mocks.sendQueued).not.toHaveBeenCalled()
    expect(readNativeChatComposerDraft(destScope)).toMatchObject({
      text: 'still typing, do not send',
      images: [{ id: 'img-1', path: '/tmp/shot.png' }]
    })
  })

  it('submits a held first message in phase 1 and keeps held files leased on owner-private staging without a second sync', async () => {
    const creationId = 'cw-held-only'
    const sessionId = 'session-held-only'
    const sourceScope = pendingCreationChatDraftScopeKey(creationId)
    const handoffScope = crossWindowHandoffStagingScopeKey(creationId)
    const destScope = structuredAgentSessionDraftScopeKey(sessionId)
    scopesToClean.add(sourceScope)
    scopesToClean.add(destScope)

    const request = makeRequest()
    seedWorktreeStore(
      makePending(creationId, request, {
        heldChatMessage: 'Run the migration',
        heldChatAttachments: [{ id: 'held-img', path: '/tmp/schema.png' }],
        heldChatSkills: [{ name: 'db', path: '/skills/db' }]
      })
    )
    stageNativeChatDraftFile(sourceScope, '/tmp/schema.png')
    holdNativeChatStagedInput(sourceScope, {
      text: 'Run the migration',
      attachments: [{ path: '/tmp/schema.png' }]
    })

    const firstDelivered = Promise.withResolvers<{ delivered: boolean }>()
    let capturedPlan: CapturedPlan | undefined
    let syncCount = 0
    installOwnerWindowTabStub({
      sessionId,
      tabId: 'tab-held-only',
      onPlan: (plan) => {
        capturedPlan = plan
      },
      firstMessageDelivered: firstDelivered.promise
    })
    installTwoWindowDispatchMock({
      onSyncPayload: () => {
        syncCount += 1
      }
    })

    await dispatchWorktreeCreationInOwnerWindow({
      creationId,
      request,
      result: { worktree: makeWorktree({ id: WT_ID, repoId: REPO_ID, path: '/repo/feature' }) },
      target: TARGET,
      structuredLaunch: true,
      creationHostId: 'local'
    })

    expect(syncCount).toBe(0)
    expect(capturedPlan?.prompt).toBe('Run the migration')
    expect(capturedPlan?.promptDelivery).toBe('auto-submit')
    expect(capturedPlan?.promptAttachments).toEqual([{ path: '/tmp/schema.png', previewUri: '' }])
    expect(capturedPlan?.promptSkills).toEqual([{ name: 'db', path: '/skills/db' }])
    expect(getNativeChatStagedFilePaths(handoffScope)).toEqual(['/tmp/schema.png'])
    expect(getNativeChatStagedFilePaths(sourceScope)).toEqual([])
    expect(readNativeChatComposerDraft(destScope).text).toBe('')
    expect(mocks.sendQueued).not.toHaveBeenCalled()

    firstDelivered.resolve({ delivered: true })
    await vi.waitFor(() => expect(getNativeChatStagedFilePaths(handoffScope)).toEqual([]))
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

  it('transfers late typing and late staged images to the owner composer without dimming or submitting', async () => {
    const creationId = 'cw-late-draft-edit'
    const sessionId = 'session-late-draft-edit'
    const sourceScope = pendingCreationChatDraftScopeKey(creationId)
    const destScope = structuredAgentSessionDraftScopeKey(sessionId)
    scopesToClean.add(sourceScope)
    scopesToClean.add(destScope)

    const request = makeRequest()
    seedWorktreeStore(makePending(creationId, request))
    updateNativeChatComposerDraft(sourceScope, { text: 'before handoff' }, 'immediate')

    const ownerReady = Promise.withResolvers<void>()
    let capturedPlan: CapturedPlan | undefined
    installOwnerWindowTabStub({
      sessionId,
      tabId: 'tab-late-draft-edit',
      onPlan: (plan) => {
        capturedPlan = plan
      }
    })
    installTwoWindowDispatchMock({
      beforeOwnerLaunch: () => ownerReady.promise
    })

    const pendingDispatch = dispatchWorktreeCreationInOwnerWindow({
      creationId,
      request,
      result: { worktree: makeWorktree({ id: WT_ID, repoId: REPO_ID, path: '/repo/feature' }) },
      target: TARGET,
      structuredLaunch: true,
      creationHostId: 'local'
    })

    expect(useAppStore.getState().pendingWorktreeCreations[creationId]?.chatInputHandedOff).toBe(
      undefined
    )

    stageNativeChatDraftFile(sourceScope, '/tmp/late-draft.png')
    updateNativeChatComposerDraft(
      sourceScope,
      {
        text: 'before handoff and typed after',
        images: [{ id: 'late-img', path: '/tmp/late-draft.png' }]
      },
      'immediate'
    )

    ownerReady.resolve()
    await pendingDispatch

    expect(capturedPlan?.prompt).toBe('')
    expect(mocks.sendQueued).not.toHaveBeenCalled()
    expect(readNativeChatComposerDraft(destScope)).toMatchObject({
      text: 'before handoff and typed after',
      images: [{ id: 'late-img', path: '/tmp/late-draft.png' }]
    })
    expect(getNativeChatStagedFilePaths(destScope)).toEqual(['/tmp/late-draft.png'])
  })

  it('delivers late queued text and image follow-ups once in order after the opening turn and ignores duplicate sync replay', async () => {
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
    let syncPayload: OwnershipWorktreeCreationInputSyncPayload | undefined
    let syncCount = 0
    installOwnerWindowTabStub({
      sessionId,
      tabId: 'tab-late-queued-followup',
      onPlan: (plan) => {
        capturedPlan = plan
      },
      firstMessageDelivered: firstDelivered.promise
    })
    mocks.sendQueued.mockImplementation(() => ({
      clientMessageId: 'queued-msg',
      outcome: Promise.resolve('recorded')
    }))
    installTwoWindowDispatchMock({
      beforeOwnerLaunch: () => ownerReady.promise,
      onSyncPayload: (payload) => {
        syncCount += 1
        syncPayload = payload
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

    expect(syncCount).toBe(1)
    expect(capturedPlan?.prompt).toBe('First message')
    expect(mocks.sendQueued).not.toHaveBeenCalled()
    expect(readNativeChatComposerDraft(destScope).text).toBe('Trailing after q3')
    expect(getNativeChatStagedFilePaths(destScope)).toEqual(['/tmp/q2.png', '/tmp/q3-only.png'])

    // Replaying the same sync payload must not duplicate queued messages or the draft.
    expect(syncPayload).toBeDefined()
    applyCrossWindowWorktreeChatInputSync(syncPayload!)

    firstDelivered.resolve({ delivered: true })
    await vi.waitFor(() => expect(mocks.sendQueued).toHaveBeenCalledTimes(3))
    expect(mocks.sendQueued.mock.calls[0][0]).toMatchObject({
      sessionId,
      text: 'Early queued follow-up',
      attachments: []
    })
    expect(mocks.sendQueued.mock.calls[1][0]).toMatchObject({
      sessionId,
      text: 'Queued after handoff',
      attachments: [{ path: '/tmp/q2.png', previewUri: '' }]
    })
    expect(mocks.sendQueued.mock.calls[2][0]).toMatchObject({
      sessionId,
      text: '',
      attachments: [{ path: '/tmp/q3-only.png', previewUri: '' }]
    })
    await vi.waitFor(() => expect(getNativeChatStagedFilePaths(destScope)).toEqual([]))
    expect(readNativeChatComposerDraft(destScope).text).toBe('Trailing after q3')
  })

  it('does not send a queued row deleted before handoff completion', async () => {
    const creationId = 'cw-deleted-queued-row'
    const sessionId = 'session-deleted-queued-row'
    const sourceScope = pendingCreationChatDraftScopeKey(creationId)
    const destScope = structuredAgentSessionDraftScopeKey(sessionId)
    scopesToClean.add(sourceScope)
    scopesToClean.add(destScope)

    const request = makeRequest()
    seedWorktreeStore(
      makePending(creationId, request, {
        heldChatMessage: 'First message',
        queuedChatMessages: [
          { id: 'q-delete', text: 'Do NOT send this' },
          { id: 'q-keep', text: 'Keep this follow-up' }
        ]
      })
    )

    const ownerReady = Promise.withResolvers<void>()
    const firstDelivered = Promise.withResolvers<{ delivered: boolean }>()
    installOwnerWindowTabStub({
      sessionId,
      tabId: 'tab-deleted-queued-row',
      onPlan: () => {},
      firstMessageDelivered: firstDelivered.promise
    })
    mocks.sendQueued.mockImplementation(() => ({
      clientMessageId: 'queued-msg',
      outcome: Promise.resolve('recorded')
    }))
    installTwoWindowDispatchMock({
      beforeOwnerLaunch: () => ownerReady.promise
    })

    const pendingDispatch = dispatchWorktreeCreationInOwnerWindow({
      creationId,
      request,
      result: { worktree: makeWorktree({ id: WT_ID, repoId: REPO_ID, path: '/repo/feature' }) },
      target: TARGET,
      structuredLaunch: true,
      creationHostId: 'local'
    })

    // User deletes q-delete from the pending queue while the owner window is still preparing.
    useAppStore.getState().updatePendingWorktreeCreation(creationId, {
      queuedChatMessages: [{ id: 'q-keep', text: 'Keep this follow-up' }]
    })

    ownerReady.resolve()
    await pendingDispatch

    firstDelivered.resolve({ delivered: true })
    await vi.waitFor(() => expect(mocks.sendQueued).toHaveBeenCalledTimes(1))
    expect(mocks.sendQueued.mock.calls[0][0]).toMatchObject({
      sessionId,
      text: 'Keep this follow-up'
    })
  })

  it('keeps the upload lease when an early draft image is queued late during handoff', async () => {
    const creationId = 'cw-early-draft-img-sent-late'
    const sessionId = 'session-early-draft-img-sent-late'
    const sourceScope = pendingCreationChatDraftScopeKey(creationId)
    const destScope = structuredAgentSessionDraftScopeKey(sessionId)
    scopesToClean.add(sourceScope)
    scopesToClean.add(destScope)

    const request = makeRequest()
    seedWorktreeStore(
      makePending(creationId, request, {
        heldChatMessage: 'First message'
      })
    )
    // Early draft has a staged image before cross-window handoff begins.
    stageNativeChatDraftFile(sourceScope, '/tmp/early.png')
    updateNativeChatComposerDraft(
      sourceScope,
      { text: '', images: [{ id: 'early-img', path: '/tmp/early.png' }] },
      'immediate'
    )

    const ownerReady = Promise.withResolvers<void>()
    const firstDelivered = Promise.withResolvers<{ delivered: boolean }>()
    installOwnerWindowTabStub({
      sessionId,
      tabId: 'tab-early-draft-img',
      onPlan: () => {},
      firstMessageDelivered: firstDelivered.promise
    })
    mocks.sendQueued.mockImplementation(() => ({
      clientMessageId: 'late-early-img-msg',
      outcome: Promise.resolve('recorded')
    }))
    installTwoWindowDispatchMock({
      beforeOwnerLaunch: () => ownerReady.promise
    })

    const pendingDispatch = dispatchWorktreeCreationInOwnerWindow({
      creationId,
      request,
      result: { worktree: makeWorktree({ id: WT_ID, repoId: REPO_ID, path: '/repo/feature' }) },
      target: TARGET,
      structuredLaunch: true,
      creationHostId: 'local'
    })

    // During handoff, the user submits the early draft image as a queued message and clears the draft.
    holdNativeChatStagedInput(
      sourceScope,
      { text: '', attachments: [{ path: '/tmp/early.png' }] },
      { keepEarlier: true }
    )
    useAppStore.getState().updatePendingWorktreeCreation(creationId, {
      queuedChatMessages: [
        { id: 'q-early-img', text: '', attachments: [{ id: 'early-img', path: '/tmp/early.png' }] }
      ]
    })
    updateNativeChatComposerDraft(sourceScope, { text: '', images: [] }, 'immediate')

    ownerReady.resolve()
    await pendingDispatch

    // Before the opening turn finishes, the early image lease MUST still be held on destScope.
    expect(getNativeChatStagedFilePaths(destScope)).toEqual(['/tmp/early.png'])
    expect(readNativeChatComposerDraft(destScope).text).toBe('')
    expect(mocks.sendQueued).not.toHaveBeenCalled()

    firstDelivered.resolve({ delivered: true })
    await vi.waitFor(() => expect(mocks.sendQueued).toHaveBeenCalledTimes(1))
    expect(mocks.sendQueued.mock.calls[0][0]).toMatchObject({
      sessionId,
      text: '',
      attachments: [{ path: '/tmp/early.png', previewUri: '' }]
    })
    await vi.waitFor(() => expect(getNativeChatStagedFilePaths(destScope)).toEqual([]))
  })

  it('delivers a first message submitted after cross-window handoff starts when none was held initially', async () => {
    const creationId = 'cw-late-first-send'
    const sessionId = 'session-late-first-send'
    const sourceScope = pendingCreationChatDraftScopeKey(creationId)
    const destScope = structuredAgentSessionDraftScopeKey(sessionId)
    scopesToClean.add(sourceScope)
    scopesToClean.add(destScope)

    const request = makeRequest()
    seedWorktreeStore(makePending(creationId, request))
    updateNativeChatComposerDraft(sourceScope, { text: 'Half-typed' }, 'immediate')

    const ownerReady = Promise.withResolvers<void>()
    installOwnerWindowTabStub({
      sessionId,
      tabId: 'tab-late-first-send',
      onPlan: () => {}
    })
    mocks.sendQueued.mockImplementation(() => ({
      clientMessageId: 'late-first-msg',
      outcome: Promise.resolve('recorded')
    }))
    installTwoWindowDispatchMock({
      beforeOwnerLaunch: () => ownerReady.promise
    })

    const pendingDispatch = dispatchWorktreeCreationInOwnerWindow({
      creationId,
      request,
      result: { worktree: makeWorktree({ id: WT_ID, repoId: REPO_ID, path: '/repo/feature' }) },
      target: TARGET,
      structuredLaunch: true,
      creationHostId: 'local'
    })

    useAppStore.getState().updatePendingWorktreeCreation(creationId, {
      heldChatMessage: 'Half-typed and sent'
    })
    updateNativeChatComposerDraft(sourceScope, { text: '', images: [] }, 'immediate')

    ownerReady.resolve()
    await pendingDispatch

    await vi.waitFor(() => expect(mocks.sendQueued).toHaveBeenCalledTimes(1))
    expect(mocks.sendQueued.mock.calls[0][0]).toMatchObject({
      sessionId,
      text: 'Half-typed and sent',
      attachments: []
    })
    expect(readNativeChatComposerDraft(destScope).text).toBe('')
  })

  it('never writes to the shared pending draft scope or other windows drafts from the owner side', async () => {
    const creationId = 'cw-no-cross-window-draft-clobber'
    const sessionId = 'session-no-clobber'
    const sourceScope = pendingCreationChatDraftScopeKey(creationId)
    const otherWindowScope = structuredAgentSessionDraftScopeKey('other-window-session')
    const destScope = structuredAgentSessionDraftScopeKey(sessionId)
    scopesToClean.add(sourceScope)
    scopesToClean.add(otherWindowScope)
    scopesToClean.add(destScope)

    seedWorktreeStore()
    updateNativeChatComposerDraft(sourceScope, { text: 'creator live draft' }, 'immediate')
    stageNativeChatDraftFile(otherWindowScope, '/tmp/other.png')
    updateNativeChatComposerDraft(
      otherWindowScope,
      { text: 'other window draft', images: [{ id: 'other-img', path: '/tmp/other.png' }] },
      'immediate'
    )

    let sourceDraftNotifications = 0
    let otherDraftNotifications = 0
    const unsubSource = subscribeToNativeChatComposerDraft(sourceScope, () => {
      sourceDraftNotifications += 1
    })
    const unsubOther = subscribeToNativeChatComposerDraft(otherWindowScope, () => {
      otherDraftNotifications += 1
    })

    try {
      installOwnerWindowTabStub({
        sessionId,
        tabId: 'tab-no-clobber',
        onPlan: () => {}
      })

      const launchOutcome = await launchCreatedWorktreeFromCrossWindowPayload(WT_ID, 'local', {
        kind: 'worktree-creation',
        creationId,
        repoId: REPO_ID,
        agent: 'claude',
        agentLaunchRoute: 'structured-native-chat',
        structuredLaunch: true,
        quickPrompt: '',
        hasPendingChatInput: true
      })
      expect(launchOutcome.ok).toBe(true)

      const syncOutcome = applyCrossWindowWorktreeChatInputSync({
        kind: 'worktree-creation-input-sync',
        creationId,
        repoId: REPO_ID,
        composerDraft: { text: 'creator live draft' }
      })
      expect(syncOutcome.ok).toBe(true)

      expect(sourceDraftNotifications).toBe(0)
      expect(otherDraftNotifications).toBe(0)
      expect(readNativeChatComposerDraft(sourceScope).text).toBe('creator live draft')
      expect(readNativeChatComposerDraft(otherWindowScope)).toMatchObject({
        text: 'other window draft',
        images: [{ id: 'other-img', path: '/tmp/other.png' }]
      })
      expect(getNativeChatStagedFilePaths(otherWindowScope)).toEqual(['/tmp/other.png'])
      expect(readNativeChatComposerDraft(destScope).text).toBe('creator live draft')
    } finally {
      unsubSource()
      unsubOther()
    }
  })
})

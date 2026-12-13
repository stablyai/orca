import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import {
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '@/components/native-chat/drafts/native-chat-composer-draft-store'
import { deleteNativeChatComposerDraft } from '@/components/native-chat/drafts/native-chat-composer-draft-removal'
import { structuredAgentSessionDraftScopeKey } from '@/components/native-chat/drafts/native-chat-draft-scope'
import type { OwnershipWorktreeCreationLaunchPayload } from '../../../../../shared/window-ownership/window-ownership-contracts'
import { workspaceIdentityOf } from '../../../../../shared/window-ownership/window-claims'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import {
  pendingCreationChatDraftScopeKey,
  type PendingWorktreeCreation,
  type WorktreeCreationRequest
} from './pending-worktree-creation'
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
  mocks.sendQueued.mockReset()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

describe('cross-window worktree creation native chat handoff', () => {
  it('places unsent typed composer text in the owner window composer without submitting it', async () => {
    const creationId = 'cw-unsent-typed'
    const sessionId = 'session-unsent-typed'
    const sourceScope = pendingCreationChatDraftScopeKey(creationId)
    const destScope = structuredAgentSessionDraftScopeKey(sessionId)
    scopesToClean.add(sourceScope)
    scopesToClean.add(destScope)

    const request = makeRequest()
    seedWorktreeStore(makePending(creationId, request))
    updateNativeChatComposerDraft(
      sourceScope,
      { text: 'still typing, do not send', images: [{ id: 'img-1', path: '/tmp/shot.png' }] },
      'immediate'
    )

    let sentPayload: OwnershipWorktreeCreationLaunchPayload | undefined
    let capturedPlan: CapturedPlan | undefined
    installOwnerWindowTabStub({
      sessionId,
      tabId: 'tab-unsent-typed',
      onPlan: (plan) => {
        capturedPlan = plan
      }
    })
    mocks.dispatch.mockImplementation(
      async ({ payload }: { payload: OwnershipWorktreeCreationLaunchPayload }) => {
        sentPayload = structuredClone(payload)
        // Simulate separate owner renderer process with no pre-synced draft in memory.
        deleteNativeChatComposerDraft(sourceScope)
        const outcome = await launchCreatedWorktreeFromCrossWindowPayload(
          WT_ID,
          'local',
          sentPayload
        )
        return outcome.ok
          ? { ok: true, windowKey: 'win-2' }
          : { ok: false, code: 'launch_failed', message: outcome.message }
      }
    )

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
    expect(sentPayload?.composerDraft).toEqual({
      text: 'still typing, do not send',
      images: [{ id: 'img-1', path: '/tmp/shot.png' }]
    })
    expect(capturedPlan?.prompt).toBe('')
    expect(capturedPlan?.requestedSurface).toBe('chat')
    expect(mocks.sendQueued).not.toHaveBeenCalled()
    expect(readNativeChatComposerDraft(destScope)).toMatchObject({
      text: 'still typing, do not send',
      images: [{ id: 'img-1', path: '/tmp/shot.png' }]
    })
  })

  it('keeps a seeded draft as an unsent composer draft in the owner window', async () => {
    const creationId = 'cw-seeded-draft'
    const sessionId = 'session-seeded-draft'
    const sourceScope = pendingCreationChatDraftScopeKey(creationId)
    const destScope = structuredAgentSessionDraftScopeKey(sessionId)
    scopesToClean.add(sourceScope)
    scopesToClean.add(destScope)

    const request = makeRequest({
      launchDraftPrompt: 'Investigate STA-27710',
      promptDelivery: 'draft'
    })
    seedWorktreeStore(makePending(creationId, request))
    // Matches seedPendingChatDraft in worktree-creation-flow.ts.
    updateNativeChatComposerDraft(sourceScope, { text: 'Investigate STA-27710' }, 'immediate')

    let capturedPlan: CapturedPlan | undefined
    installOwnerWindowTabStub({
      sessionId,
      tabId: 'tab-seeded-draft',
      onPlan: (plan) => {
        capturedPlan = plan
      }
    })
    mocks.dispatch.mockImplementation(
      async ({ payload }: { payload: OwnershipWorktreeCreationLaunchPayload }) => {
        const cloned = structuredClone(payload)
        deleteNativeChatComposerDraft(sourceScope)
        const outcome = await launchCreatedWorktreeFromCrossWindowPayload(WT_ID, 'local', cloned)
        return { ok: outcome.ok, windowKey: 'win-2' }
      }
    )

    await dispatchWorktreeCreationInOwnerWindow({
      creationId,
      request,
      result: { worktree: makeWorktree({ id: WT_ID, repoId: REPO_ID, path: '/repo/feature' }) },
      target: TARGET,
      structuredLaunch: true,
      creationHostId: 'local'
    })

    expect(capturedPlan?.prompt).toBe('')
    expect(capturedPlan?.requestedSurface).toBe('chat')
    expect(readNativeChatComposerDraft(destScope).text).toBe('Investigate STA-27710')
  })

  it('submits a held first message and drops any stale owner-side draft when composer is empty', async () => {
    const creationId = 'cw-held-only'
    const sessionId = 'session-held-only'
    const sourceScope = pendingCreationChatDraftScopeKey(creationId)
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

    let capturedPlan: CapturedPlan | undefined
    installOwnerWindowTabStub({
      sessionId,
      tabId: 'tab-held-only',
      onPlan: (plan) => {
        capturedPlan = plan
      },
      firstMessageDelivered: Promise.resolve({ delivered: true })
    })
    mocks.dispatch.mockImplementation(
      async ({ payload }: { payload: OwnershipWorktreeCreationLaunchPayload }) => {
        const cloned = structuredClone(payload)
        // Simulate a stale BroadcastChannel-synced draft on the owner window after creator cleared it.
        updateNativeChatComposerDraft(sourceScope, { text: 'stale draft' }, 'immediate')
        const outcome = await launchCreatedWorktreeFromCrossWindowPayload(WT_ID, 'local', cloned)
        return { ok: outcome.ok, windowKey: 'win-2' }
      }
    )

    await dispatchWorktreeCreationInOwnerWindow({
      creationId,
      request,
      result: { worktree: makeWorktree({ id: WT_ID, repoId: REPO_ID, path: '/repo/feature' }) },
      target: TARGET,
      structuredLaunch: true,
      creationHostId: 'local'
    })

    expect(capturedPlan?.prompt).toBe('Run the migration')
    expect(capturedPlan?.promptDelivery).toBe('auto-submit')
    expect(capturedPlan?.promptAttachments).toEqual([{ path: '/tmp/schema.png', previewUri: '' }])
    expect(capturedPlan?.promptSkills).toEqual([{ name: 'db', path: '/skills/db' }])
    expect(readNativeChatComposerDraft(destScope).text).toBe('')
    expect(mocks.sendQueued).not.toHaveBeenCalled()
  })

  it('delivers held first message, queued follow-ups with attachments and skills, and trailing unsent draft', async () => {
    const creationId = 'cw-held-queued-draft'
    const sessionId = 'session-held-queued-draft'
    const sourceScope = pendingCreationChatDraftScopeKey(creationId)
    const destScope = structuredAgentSessionDraftScopeKey(sessionId)
    scopesToClean.add(sourceScope)
    scopesToClean.add(destScope)

    const request = makeRequest()
    seedWorktreeStore(
      makePending(creationId, request, {
        heldChatMessage: 'First sent message',
        queuedChatMessages: [
          {
            id: 'q1',
            text: 'Second queued message',
            attachments: [{ id: 'q1-img', path: '/tmp/q1.png' }],
            skills: [{ name: 'test-runner', path: '/skills/test-runner' }]
          },
          {
            id: 'q2',
            text: 'Third queued message'
          }
        ]
      })
    )
    updateNativeChatComposerDraft(sourceScope, { text: 'Trailing unsent draft' }, 'immediate')

    const firstDelivered = Promise.withResolvers<{ delivered: boolean }>()
    let capturedPlan: CapturedPlan | undefined
    installOwnerWindowTabStub({
      sessionId,
      tabId: 'tab-held-queued-draft',
      onPlan: (plan) => {
        capturedPlan = plan
      },
      firstMessageDelivered: firstDelivered.promise
    })
    mocks.sendQueued.mockImplementation(() => ({
      clientMessageId: 'queued-msg',
      outcome: Promise.resolve('recorded')
    }))
    mocks.dispatch.mockImplementation(
      async ({ payload }: { payload: OwnershipWorktreeCreationLaunchPayload }) => {
        const cloned = structuredClone(payload)
        deleteNativeChatComposerDraft(sourceScope)
        const outcome = await launchCreatedWorktreeFromCrossWindowPayload(WT_ID, 'local', cloned)
        return { ok: outcome.ok, windowKey: 'win-2' }
      }
    )

    await dispatchWorktreeCreationInOwnerWindow({
      creationId,
      request,
      result: { worktree: makeWorktree({ id: WT_ID, repoId: REPO_ID, path: '/repo/feature' }) },
      target: TARGET,
      structuredLaunch: true,
      creationHostId: 'local'
    })

    expect(capturedPlan?.prompt).toBe('First sent message')
    expect(capturedPlan?.promptDelivery).toBe('auto-submit')
    expect(readNativeChatComposerDraft(destScope).text).toBe('Trailing unsent draft')
    // Queued follow-ups wait for the first message before sending.
    expect(mocks.sendQueued).not.toHaveBeenCalled()

    firstDelivered.resolve({ delivered: true })
    await vi.waitFor(() => expect(mocks.sendQueued).toHaveBeenCalledTimes(2))

    expect(mocks.sendQueued.mock.calls[0][0]).toMatchObject({
      sessionId,
      text: 'Second queued message',
      attachments: [{ path: '/tmp/q1.png', previewUri: '' }],
      skills: [{ name: 'test-runner', path: '/skills/test-runner' }]
    })
    expect(mocks.sendQueued.mock.calls[1][0]).toMatchObject({
      sessionId,
      text: 'Third queued message',
      attachments: []
    })
    expect(readNativeChatComposerDraft(destScope).text).toBe('Trailing unsent draft')
  })
})

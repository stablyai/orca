import { pickedAudioFiles } from '@/store/native-chat/drafts/native-chat-audio-references'
import type * as RuntimeRpcCallModule from '@/runtime/rpc/calls/runtime-rpc-call'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import {
  drawTabsFromMain,
  type TabsDrawnFromMain
} from '@/store/slices/tabs/tabs-drawn-from-main.test-fixture'
import { layoutApplyTestTransport } from '@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture'
import {
  holdNativeChatStagedInput,
  moveNativeChatStagedFiles,
  releaseNativeChatStagedFiles,
  isNativeChatStagedFileInScope,
  reconcileNativeChatStagedDraft,
  stageNativeChatDraftFile
} from '@/store/native-chat/drafts/native-chat-draft-attachment-staging'
import { readNativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import { structuredAgentSessionDraftScopeKey } from '@/store/native-chat/drafts/native-chat-draft-scope'
import {
  holdBrowserAttachmentFiles,
  readBrowserAttachmentFile
} from '@/lib/files/drop/browser-attachment-files'
import {
  captureWorkspaceChatDraftKeys,
  deleteWorkspaceChatDrafts
} from '@/store/slices/worktrees/teardown/removed-worktree-chat-drafts'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import {
  pendingCreationChatDraftScopeKey,
  type PendingWorktreeCreation,
  type WorktreeCreationRequest
} from './pending-worktree-creation'
import {
  batchPendingChatMessages,
  capturePendingCreationQueuedChatMessages
} from './worktree-creation-queued-chat-messages'
import { retryBackgroundWorktreeCreation } from './worktree-creation-flow'
import { makeVisiblePendingWorktreeCreation } from './pending-worktree-creation.test-fixture'

// The host refuses to open the chat, as a layout refusal does.
vi.mock('@/lib/agent-session/structured-agent-session-provisional-tab', () => ({
  beginStructuredAgentSessionProvisionalLaunch: (args: {
    onTabOpenSettled?: (tabId: string | null, reason?: 'layout-refused') => void
  }) => {
    queueMicrotask(() => args.onTabOpenSettled?.(null, 'layout-refused'))
    return {
      tab: null,
      cancel: () => {},
      settlement: Promise.resolve({ kind: 'refused' })
    }
  }
}))

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeRpcClientWithLayoutApply({
    ...(await importOriginal<typeof RuntimeRpcCallModule>()),
    callRuntimeRpc: vi.fn().mockResolvedValue({ ok: true })
  })
)
vi.mock('@/runtime/workspace-layout/frames/runtime-layout-client', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeLayoutClientWithTestFrames(await importOriginal())
)

const WT = 'repo-1::/repo/feature'

let main: TabsDrawnFromMain | undefined

afterEach(() => {
  main?.close()
  main = undefined
  useAppStore.setState(useAppStore.getInitialState(), true)
})

describe('messages queued while a worktree is created', () => {
  it('returns unsent picked audio to the new draft when the opening message fails', async () => {
    const sessionId = 'queued-audio'
    const source = pendingCreationChatDraftScopeKey('creation-audio')
    const destination = structuredAgentSessionDraftScopeKey(sessionId)
    const path = '/client/a.wav'
    const token = '@/client/a.wav'
    const text = '@/client/a.wav @/client/a.wav'
    const pickedAudio = [{ path, token, start: 15, end: 29 }]
    stageNativeChatDraftFile(source, path)
    holdNativeChatStagedInput(source, { text }, { keepEarlier: true })
    reconcileNativeChatStagedDraft(source, { text: '', images: [] })
    const queued = capturePendingCreationQueuedChatMessages(source, {
      request: { agent: 'codex' },
      queuedChatMessages: [{ id: 'q', text, pickedAudio }]
    })
    moveNativeChatStagedFiles(source, destination)
    try {
      await queued.deliver({
        sessionId,
        target: { kind: 'environment', environmentId: 'paired' },
        joinsTurn: true,
        isLive: () => true,
        firstMessage: Promise.resolve(false)
      })
      const draft = readNativeChatComposerDraft(destination)
      expect(draft.text).toBe(text)
      expect(pickedAudioFiles(draft.document, draft.text).picked).toEqual(pickedAudio)
      expect(isNativeChatStagedFileInScope(destination, path)).toBe(true)
    } finally {
      releaseNativeChatStagedFiles(destination)
    }
  })
  it('keeps separate picks of the same recording through launch and a failed opening', async () => {
    const source = pendingCreationChatDraftScopeKey('repeated')
    const sessionId = 'repeated-queued-audio'
    const destination = structuredAgentSessionDraftScopeKey(sessionId)
    const text = '@/a.wav'
    const pickedAudio = [{ path: '/a.wav', token: text, start: 0, end: 7 }]
    const pending = batchPendingChatMessages({
      ...makeVisiblePendingWorktreeCreation('repeated'),
      heldChatMessage: 'listen',
      queuedChatMessages: [
        { id: 'one', text, pickedAudio },
        { id: 'two', text, pickedAudio }
      ]
    })
    expect(pending?.heldChatMessage).toBe('listen')
    stageNativeChatDraftFile(source, '/a.wav')
    const queued = capturePendingCreationQueuedChatMessages(source, pending)
    moveNativeChatStagedFiles(source, destination)
    try {
      await queued.deliver({
        sessionId,
        target: { kind: 'local' },
        joinsTurn: true,
        isLive: () => true,
        firstMessage: Promise.resolve(false)
      })
      const draft = readNativeChatComposerDraft(destination)
      expect(draft.text).toBe('@/a.wav\n\n@/a.wav')
      expect(pickedAudioFiles(draft.document, draft.text).picked.map((span) => span.start)).toEqual(
        [0, 9]
      )
    } finally {
      releaseNativeChatStagedFiles(destination)
    }
  })

  it('keep their files through a refused chat open and Retry, until the creation is dismissed', async () => {
    const creationId = 'creation-retry'
    const scope = pendingCreationChatDraftScopeKey(creationId)
    const [token] = holdBrowserAttachmentFiles([new File(['png'], 'shot.png')])
    stageNativeChatDraftFile(scope, token)
    const sent = { text: 'look', attachments: [{ path: token }] }
    holdNativeChatStagedInput(scope, sent, { keepEarlier: true })
    // The composer clears after the send; only the queued message keeps the file now.
    reconcileNativeChatStagedDraft(scope, { text: '', images: [] })
    const request: WorktreeCreationRequest = {
      repoId: 'repo-1',
      name: 'feature',
      setupDecision: 'skip',
      agent: 'claude',
      agentLaunchRoute: 'structured-native-chat',
      pendingFirstAgentMessageRename: false,
      note: '',
      startupPlan: null,
      quickPrompt: '',
      quickTelemetry: null
    }
    const failedChatOpen: PendingWorktreeCreation = {
      creationId,
      worktreeId: WT,
      phase: 'creating',
      status: 'error',
      startedAt: 0,
      indeterminate: false,
      loaderVisible: true,
      heldChatMessage: 'first',
      queuedChatMessages: [{ id: 'q1', text: 'look', attachments: [{ id: 'a1', path: token }] }],
      chatInputHandedOff: true,
      request
    }
    useAppStore.setState({ pendingWorktreeCreations: { [creationId]: failedChatOpen } })

    // Retry loads this chunk on demand. Wait for the refusal independently of cold module loading.
    await import('./worktree-creation-structured-session')
    retryBackgroundWorktreeCreation(creationId)
    await vi.waitFor(() =>
      expect(useAppStore.getState().pendingWorktreeCreations[creationId]?.status).toBe('error')
    )

    expect(readBrowserAttachmentFile(token)?.name).toBe('shot.png')
    useAppStore.getState().removePendingWorktreeCreation(creationId)
    expect(readBrowserAttachmentFile(token)).toBeNull()
  })

  it('come back while the workspace exists, but are not written once it has been removed', async () => {
    const kept = await closeChatBeforeQueueSends('session-kept', 'local')
    await vi.waitFor(() =>
      expect(readNativeChatComposerDraft(kept).text).toBe('and then the tests')
    )

    const removed = await closeChatBeforeQueueSends('session-removed', 'local', () =>
      removeWorkspace('local')
    )
    // Every step after the first message settles is a microtask; one macrotask turn covers them.
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(readNativeChatComposerDraft(removed).text).toBe('')
  })

  it('keep picture numbers and the selected audio occurrence when joined into one message', () => {
    const image = (id: string) => ({ id, path: `/tmp/${id}.png` })
    const clip = { path: '/client/a.wav', token: '@/client/a.wav' }
    const last = '@/client/a.wav [Image #6] @/client/a.wav'
    const pending: PendingWorktreeCreation = {
      creationId: 'creation-pictures',
      phase: 'creating',
      status: 'creating',
      startedAt: 0,
      indeterminate: false,
      loaderVisible: true,
      heldChatMessage: 'A [Image #1]',
      heldChatAttachments: [image('a')],
      queuedChatMessages: [
        { id: 'q1', text: 'B [Image #2] [Image #1]', attachments: [image('b'), image('c')] },
        { id: 'q2', text: 'D [Image #1]', attachments: [image('d')] },
        {
          id: 'q3',
          text: last,
          attachments: ['e', 'f', 'g', 'h', 'i', 'j'].map(image),
          pickedAudio: [{ ...clip, start: last.lastIndexOf(clip.token), end: last.length }]
        }
      ],
      request: {
        repoId: 'repo-1',
        name: 'feature',
        setupDecision: 'skip',
        agent: 'claude',
        pendingFirstAgentMessageRename: false,
        note: '',
        startupPlan: null,
        quickPrompt: '',
        quickTelemetry: null
      }
    }
    const batched = batchPendingChatMessages(pending)
    const expected =
      'A [Image #1]\n\nB [Image #3] [Image #2]\n\nD [Image #4]\n\n' +
      '@/client/a.wav [Image #10] @/client/a.wav'
    expect(batched?.heldChatMessage).toBe(expected)
    expect(batched?.heldChatAttachments?.map(({ id }) => id)).toEqual('abcdefghij'.split(''))
    expect(batched?.heldChatAudio).toEqual([
      { ...clip, start: expected.lastIndexOf(clip.token), end: expected.length }
    ])

    const typedLast = {
      ...pending,
      queuedChatMessages: [{ id: 'q1', text: 'typed [Image #1]' }]
    }
    expect(batchPendingChatMessages(typedLast)).toBe(typedLast)
    const typedFirst = {
      ...pending,
      heldChatMessage: 'typed [Image #1]',
      heldChatAttachments: undefined
    }
    expect(batchPendingChatMessages(typedFirst)).toBe(typedFirst)
  })
})

const HOST_A = 'runtime:env-a'

/** Each test passes its own `sessionId`, so no draft or claim carries over between tests.
 *  Opens the creation's chat tab on `executionHostId`, closes it before the queue sends, then
 *  reports the first message delivered. `beforeFirst` runs after the close. */
async function closeChatBeforeQueueSends(
  sessionId: string,
  executionHostId: Tab['executionHostId'],
  beforeFirst?: () => void
): Promise<string> {
  const tab: Tab = {
    id: 'tab-1',
    entityId: sessionId,
    groupId: 'group-1',
    worktreeId: WT,
    executionHostId,
    contentType: 'agent-session',
    agentSessionAgent: 'claude',
    label: 'Claude',
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 0
  }
  useAppStore.setState({
    repos: [{ id: 'repo-1', path: '/repo', displayName: 'repo', badgeColor: '', addedAt: 0 }],
    worktreesByRepo: {
      'repo-1': [makeWorktree({ id: WT, repoId: 'repo-1', path: '/repo/feature' })]
    },
    activeWorktreeId: WT,
    activeWorkspaceExecutionHostId: 'local',
    unifiedTabsByWorktree: { [WT]: [tab] },
    groupsByWorktree: {
      [WT]: [{ id: 'group-1', worktreeId: WT, activeTabId: tab.id, tabOrder: [tab.id] }]
    }
  })
  main?.close()
  if (executionHostId === 'local') {
    main = await drawTabsFromMain(useAppStore)
  } else {
    main = undefined
    layoutApplyTestTransport.answerWith({ refuse: 'workspace_not_found' })
  }
  const queued = capturePendingCreationQueuedChatMessages(
    pendingCreationChatDraftScopeKey(`creation-${sessionId}`),
    { queuedChatMessages: [{ id: 'q1', text: 'and then the tests' }] }
  )
  const firstMessage = Promise.withResolvers<{ delivered: boolean }>()
  queued.deliverToTab(tab.id, firstMessage.promise)
  useAppStore.getState().closeUnifiedTab(tab.id)
  await (main ? main.settle() : layoutApplyTestTransport.settle())
  beforeFirst?.()
  firstMessage.resolve({ delivered: true })
  return structuredAgentSessionDraftScopeKey(sessionId)
}

/** The draft cleanup a workspace's removal runs for that host's copy. */
function removeWorkspace(executionHostId: 'local' | typeof HOST_A): void {
  deleteWorkspaceChatDrafts(
    captureWorkspaceChatDraftKeys(useAppStore.getState(), [{ workspaceId: WT, executionHostId }])
  )
}

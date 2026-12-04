import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import {
  holdNativeChatStagedInput,
  reconcileNativeChatStagedDraft,
  stageNativeChatDraftFile
} from '@/components/native-chat/drafts/native-chat-draft-attachment-staging'
import { readNativeChatComposerDraft } from '@/components/native-chat/drafts/native-chat-composer-draft-store'
import { structuredAgentSessionDraftScopeKey } from '@/components/native-chat/drafts/native-chat-draft-scope'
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
import { capturePendingCreationQueuedChatMessages } from './worktree-creation-queued-chat-messages'
import { retryBackgroundWorktreeCreation } from './worktree-creation-flow'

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

const WT = 'repo-1::/repo/feature'

afterEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
})

describe('messages queued while a worktree is created', () => {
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

    retryBackgroundWorktreeCreation(creationId)
    await vi.waitFor(() =>
      expect(useAppStore.getState().pendingWorktreeCreations[creationId]?.status).toBe('error')
    )

    expect(readBrowserAttachmentFile(token)?.name).toBe('shot.png')
    useAppStore.getState().removePendingWorktreeCreation(creationId)
    expect(readBrowserAttachmentFile(token)).toBeNull()
  })

  it('go back to the chat’s draft when its tab closes, and that workspace’s removal deletes it', async () => {
    const tab: Tab = {
      id: 'tab-1',
      entityId: 'session-1',
      groupId: 'group-1',
      worktreeId: WT,
      executionHostId: 'local',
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
      unifiedTabsByWorktree: { [WT]: [tab] },
      groupsByWorktree: {
        [WT]: [{ id: 'group-1', worktreeId: WT, activeTabId: tab.id, tabOrder: [tab.id] }]
      }
    })
    const draftScope = structuredAgentSessionDraftScopeKey(tab.entityId)
    const queued = capturePendingCreationQueuedChatMessages(
      pendingCreationChatDraftScopeKey('creation-close'),
      { queuedChatMessages: [{ id: 'q1', text: 'and then the tests' }] }
    )
    const firstMessage = Promise.withResolvers<{ delivered: boolean }>()

    queued.deliverToTab(tab.id, firstMessage.promise)
    useAppStore.getState().closeUnifiedTab(tab.id)
    firstMessage.resolve({ delivered: true })

    await vi.waitFor(() =>
      expect(readNativeChatComposerDraft(draftScope).text).toBe('and then the tests')
    )
    deleteWorkspaceChatDrafts(
      captureWorkspaceChatDraftKeys(useAppStore.getState(), [
        { workspaceId: WT, executionHostId: 'local' }
      ])
    )
    expect(readNativeChatComposerDraft(draftScope).text).toBe('')
  })
})

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { Worktree } from '../../../../shared/worktree/types'
import type { AppState } from '@/store/types'
import { takePendingBackgroundTerminalWorktreeMount } from '@/components/terminal/workspace-mounting/background-terminal-worktree-mount'
import {
  detachNativeChatStagedFiles,
  getNativeChatStagedFilePaths,
  hasNativeChatStagedFiles,
  releaseNativeChatStagedFiles,
  stageNativeChatDraftFile
} from '@/components/native-chat/drafts/native-chat-draft-attachment-staging'
import * as provisionalTab from '@/lib/agent-session/structured-agent-session-provisional-tab'
import { launchWorkItemDirectFromCrossWindowPayload } from '@/lib/workspace/creation/work-item/launch-work-item-direct-cross-window'
import { pendingCreationChatDraftScopeKey } from '@/lib/workspace/creation/pending-worktree-creation'
import { launchCreatedWorktreeFromCrossWindowPayload } from '@/lib/workspace/creation/worktree-creation-flow-launch'
import { useAppStore } from '@/store/index'

const REPO_ID = 'repo-chat-setup'
const ACTIVE_WS = `${REPO_ID}::/tmp/existing-active`
const CREATED_WS = `${REPO_ID}::/tmp/created-chat-ws`

function makeRepo(): AppState['repos'][number] {
  return {
    id: REPO_ID,
    path: '/tmp/repo-chat-setup',
    displayName: 'repo-chat-setup',
    badgeColor: '#000000',
    addedAt: 0
  }
}

function makeWorktree(id: string, path: string, displayName: string): Worktree {
  return {
    id,
    repoId: REPO_ID,
    hostId: LOCAL_EXECUTION_HOST_ID,
    path,
    head: 'abc123',
    branch: `refs/heads/${displayName}`,
    isBare: false,
    isMainWorktree: false,
    displayName,
    comment: '',
    linkedIssue: null,
    linkedLinearIssue: null,
    linkedPR: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0
  }
}

describe('cross-window chat launch real-store invariants', () => {
  const initialState = useAppStore.getState()
  const originalWindow = globalThis.window

  beforeEach(() => {
    takePendingBackgroundTerminalWorktreeMount(CREATED_WS)
    Object.defineProperty(globalThis, 'window', {
      value: {
        dispatchEvent: () => true,
        api: {
          runtime: {
            // Keep layout-apply RPCs in flight so optimistic tabs stay inspectable without rollback or post-reply consumption.
            call: () => new Promise(() => {})
          }
        }
      },
      configurable: true,
      writable: true
    })
    const repo = makeRepo()
    const activeWt = makeWorktree(ACTIVE_WS, '/tmp/existing-active', 'existing-active')
    const createdWt = makeWorktree(CREATED_WS, '/tmp/created-chat-ws', 'created-chat-ws')
    useAppStore.setState({
      ...initialState,
      repos: [repo],
      worktreesByRepo: { [REPO_ID]: [activeWt, createdWt] },
      activeRepoId: REPO_ID,
      activeWorktreeId: ACTIVE_WS,
      activeTabId: null,
      tabsByWorktree: {},
      unifiedTabsByWorktree: {},
      activeTabIdByWorktree: {},
      pendingStartupByTabId: {},
      pendingIssueCommandSplitByTabId: {},
      defaultTerminalTabsAppliedByWorktreeId: {}
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    useAppStore.setState(initialState)
    Object.defineProperty(globalThis, 'window', {
      value: originalWindow,
      configurable: true,
      writable: true
    })
  })

  it('seeds setup, issue command, and default tabs for a cross-window worktree-creation chat launch without switching activeWorktreeId', async () => {
    let capturedPreparePrompt: unknown = null
    vi.spyOn(provisionalTab, 'beginStructuredAgentSessionProvisionalLaunch').mockImplementation(
      (args) => {
        capturedPreparePrompt = args.plan.preparePrompt
        args.beforeOpen?.()
        args.onTabOpenSettled?.('chat-tab-1')
        return {
          sessionId: 'session-1',
          executionHostId: LOCAL_EXECUTION_HOST_ID,
          tab: null,
          settlement: Promise.resolve({ kind: 'structured', sessionId: 'session-1' }),
          cancel: () => {}
        }
      }
    )

    const creationId = 'creation-chat-1'
    const scope = pendingCreationChatDraftScopeKey(creationId)
    const outcome = await launchCreatedWorktreeFromCrossWindowPayload(
      CREATED_WS,
      LOCAL_EXECUTION_HOST_ID,
      {
        kind: 'worktree-creation',
        creationId,
        repoId: REPO_ID,
        agent: 'claude',
        agentLaunchRoute: 'structured-native-chat',
        structuredLaunch: true,
        quickPrompt: 'Fix the flaky check',
        setup: {
          runnerScriptPath: '/tmp/orca-setup.sh',
          envVars: { ORCA_TEST: '1' }
        },
        issueCommand: {
          command: 'pnpm dev'
        },
        defaultTabs: {
          tabs: [{ title: 'Server', command: 'pnpm start' }],
          runCommands: true
        },
        stagedAttachmentPaths: ['/tmp/orca-staged-shot.png']
      }
    )

    expect(outcome.ok).toBe(true)
    const state = useAppStore.getState()
    expect(state.activeWorktreeId).toBe(ACTIVE_WS)

    const tabs = state.tabsByWorktree[CREATED_WS] ?? []
    expect(tabs).toHaveLength(2)

    const [serverTab, setupTab] = tabs
    expect(state.pendingStartupByTabId[serverTab.id]?.command).toBe('pnpm start')
    expect(state.pendingStartupByTabId[setupTab.id]?.command).toContain('/tmp/orca-setup.sh')
    expect(state.pendingStartupByTabId[setupTab.id]?.env?.ORCA_TEST).toBe('1')
    expect(state.pendingIssueCommandSplitByTabId[serverTab.id]?.command).toBe('pnpm dev')
    expect(state.defaultTerminalTabsAppliedByWorktreeId[CREATED_WS]).toBe(true)
    expect(takePendingBackgroundTerminalWorktreeMount(CREATED_WS)).toEqual({
      worktreeId: CREATED_WS,
      tabIds: [serverTab.id, setupTab.id]
    })

    // Staged attachments transferred across windows must re-stage into the owner scope and attach preparePrompt.
    expect(hasNativeChatStagedFiles(scope)).toBe(true)
    expect(typeof capturedPreparePrompt).toBe('function')
    detachNativeChatStagedFiles(scope)
  })

  it('seeds setup and default tabs for a cross-window work-item-direct chat launch without switching activeWorktreeId', () => {
    vi.spyOn(provisionalTab, 'beginStructuredAgentSessionProvisionalLaunch').mockImplementation(
      (args) => {
        args.beforeOpen?.()
        return {
          sessionId: 'session-wi-1',
          executionHostId: LOCAL_EXECUTION_HOST_ID,
          tab: null,
          settlement: Promise.resolve({ kind: 'structured', sessionId: 'session-wi-1' }),
          cancel: () => {}
        }
      }
    )

    const outcome = launchWorkItemDirectFromCrossWindowPayload(
      'req-wi-chat-1',
      CREATED_WS,
      LOCAL_EXECUTION_HOST_ID,
      {
        kind: 'work-item-direct',
        repoId: REPO_ID,
        agent: 'claude',
        route: 'structured-native-chat',
        prompt: 'Implement issue #42',
        promptDelivery: 'draft',
        launchSource: 'command_palette',
        setup: {
          runnerScriptPath: '/tmp/orca-setup.sh',
          envVars: {}
        },
        defaultTabs: {
          tabs: [{ title: 'Logs', command: 'tail -f app.log' }],
          runCommands: true
        }
      }
    )

    expect(outcome.ok).toBe(true)
    const state = useAppStore.getState()
    expect(state.activeWorktreeId).toBe(ACTIVE_WS)

    const tabs = state.tabsByWorktree[CREATED_WS] ?? []
    expect(tabs).toHaveLength(2)
    const [logsTab, setupTab] = tabs
    expect(state.pendingStartupByTabId[logsTab.id]?.command).toBe('tail -f app.log')
    expect(state.pendingStartupByTabId[setupTab.id]?.command).toContain('/tmp/orca-setup.sh')
    expect(state.defaultTerminalTabsAppliedByWorktreeId[CREATED_WS]).toBe(true)
    expect(takePendingBackgroundTerminalWorktreeMount(CREATED_WS)).toEqual({
      worktreeId: CREATED_WS,
      tabIds: [logsTab.id, setupTab.id]
    })
  })

  it('detaches transferred staged attachment files without unlinking them on creator cleanup', () => {
    const scope = pendingCreationChatDraftScopeKey('creation-detach-1')
    const removeFile = vi.fn(() => Promise.resolve())
    Object.defineProperty(globalThis, 'window', {
      value: { api: { fs: { removeFile } } },
      configurable: true,
      writable: true
    })
    stageNativeChatDraftFile(scope, '/tmp/staged-a.png')
    stageNativeChatDraftFile(scope, '/tmp/staged-b.png')
    expect(getNativeChatStagedFilePaths(scope)).toEqual(['/tmp/staged-a.png', '/tmp/staged-b.png'])

    detachNativeChatStagedFiles(scope)
    expect(hasNativeChatStagedFiles(scope)).toBe(false)

    // Creator cleanup runs after detach; temp files owned by the target window must NOT be unlinked.
    releaseNativeChatStagedFiles(scope)
    expect(removeFile).not.toHaveBeenCalled()
  })
})

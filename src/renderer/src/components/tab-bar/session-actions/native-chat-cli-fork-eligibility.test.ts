// @vitest-environment happy-dom
import { createElement } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  AgentSessionStatusEvent,
  AgentSessionStatusSummary
} from '#shared/agent-session/agent-session-wire'
import type { Bot } from '#shared/bot-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '#shared/execution-host/execution-host'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { publishBots, setBotHostListing } from '@/lib/bot-catalog-snapshot'
import {
  getStructuredAgentSessionStatusFeed,
  resetStructuredAgentSessionStatusFeedsForTests
} from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import { useAppStore } from '@/store/index'
import { aiVaultSessionCliForkWorktreeId } from '../../right-sidebar/ai-vault/session-actions/ai-vault-session-cli-fork'
import { NativeChatResumeInCliButton } from '../../native-chat/pane/actions/NativeChatResumeInCliButton'
import { NativeChatCliForkMenuItems } from './NativeChatCliForkMenuItems'
import {
  chatRefusesTerminalCopy,
  resolveNativeChatCliForkIdentity
} from './tab-session-history-switch'

let emitStatus: ((event: AgentSessionStatusEvent) => void) | null = null

vi.mock('@/runtime/native-chat/requests/structured-agent-session-subscriptions', () => ({
  subscribeStructuredAgentSessionStatus: async (
    _target: unknown,
    onEvent: (event: AgentSessionStatusEvent) => void
  ) => {
    emitStatus = onEvent
    return { unsubscribe: () => {} }
  }
}))

vi.mock('@/lib/bot-host-refresh', () => ({
  beginBotHostUpdate: () => {},
  followBotHostNotices: () => {},
  refreshBotHost: async () => {},
  refreshBots: async () => {}
}))

vi.mock('@/components/ui/tooltip', () => ({
  Tooltip: ({ children }: { children: React.ReactNode }) => children,
  TooltipTrigger: ({ children }: { children: React.ReactNode }) => children,
  TooltipContent: () => null
}))

vi.mock('../../right-sidebar/ai-vault/session-list/AiVaultSessionSurfaceSwitchMenuItems', () => ({
  AiVaultSessionSurfaceSwitchMenuItems: () =>
    createElement('div', { 'data-testid': 'cli-fork-menu-item' }, 'Open a copy in terminal')
}))

const FOLDER_ID = 'same-folder'
const WORKSPACE_ID = folderWorkspaceKey(FOLDER_ID)
const REMOTE_HOST = toRuntimeExecutionHostId('env-remote')
const SESSION_ID = 'session-local-1'

function makeBot(hostId: typeof LOCAL_EXECUTION_HOST_ID | typeof REMOTE_HOST): Bot {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests only read bot identity and host home.
  return {
    id: `bot-${hostId}`,
    name: 'Bot',
    folderWorkspaceId: FOLDER_ID,
    chatSessionId: 'bot-home-session',
    hostId
  } as unknown as Bot
}

function makeStatusSummary(noTerminalCopy?: boolean): AgentSessionStatusSummary {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: feed fold only reads sessionId, agent, and noTerminalCopy here.
  return {
    sessionId: SESSION_ID,
    agent: 'claude',
    ...(noTerminalCopy === undefined ? {} : { noTerminalCopy })
  } as unknown as AgentSessionStatusSummary
}

function makeLocalFolderWorkspace(): FolderWorkspace {
  return {
    id: FOLDER_ID,
    projectGroupId: 'group-1',
    name: 'same-folder',
    folderPath: '/tmp/same-folder',
    executionHostId: LOCAL_EXECUTION_HOST_ID,
    linkedTask: null,
    comment: '',
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 1,
    createdAt: 1,
    updatedAt: 1
  }
}

function seedLocalFolderWorkspace(): void {
  const prev = useAppStore.getState()
  useAppStore.setState({
    ...prev,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test only toggles botsEnabled on settings.
    settings: { ...prev.settings, botsEnabled: true } as typeof prev.settings,
    folderWorkspaces: [makeLocalFolderWorkspace()]
  })
}

describe('native chat CLI fork eligibility', () => {
  beforeEach(() => {
    emitStatus = null
    resetStructuredAgentSessionStatusFeedsForTests()
    setBotHostListing({
      hosts: [
        { hostId: LOCAL_EXECUTION_HOST_ID, state: 'live' },
        { hostId: REMOTE_HOST, state: 'live' }
      ],
      updateNeeded: []
    })
    publishBots([], undefined, LOCAL_EXECUTION_HOST_ID)
    publishBots([], undefined, REMOTE_HOST)
    seedLocalFolderWorkspace()
  })

  afterEach(() => {
    cleanup()
    publishBots([], undefined, LOCAL_EXECUTION_HOST_ID)
    publishBots([], undefined, REMOTE_HOST)
    setBotHostListing({
      hosts: [{ hostId: LOCAL_EXECUTION_HOST_ID, state: 'live' }],
      updateNeeded: []
    })
    resetStructuredAgentSessionStatusFeedsForTests()
  })

  it('qualifies bot home checks by host so a remote bot sharing folder id does not hide a local chat copy', () => {
    publishBots([makeBot(REMOTE_HOST)], undefined, REMOTE_HOST)

    const feed = getStructuredAgentSessionStatusFeed({ kind: 'local' })
    const stop = feed.activate()
    emitStatus?.({ type: 'status', session: makeStatusSummary(false) })

    try {
      const identity = resolveNativeChatCliForkIdentity(useAppStore.getState(), {
        tab: { id: 'tab-1', worktreeId: WORKSPACE_ID },
        nativeChat: { sessionId: SESSION_ID, agent: 'claude' }
      })
      expect(identity).toEqual({
        workspaceId: WORKSPACE_ID,
        sessionId: SESSION_ID,
        executionHostScope: LOCAL_EXECUTION_HOST_ID
      })

      const { queryByRole } = render(
        createElement(NativeChatResumeInCliButton, {
          tabId: 'tab-1',
          worktreeId: WORKSPACE_ID,
          nativeChat: { sessionId: SESSION_ID, agent: 'claude' }
        })
      )
      expect(queryByRole('button')).not.toBeNull()

      // Older-host fallback (noTerminalCopy omitted) must also qualify by host.
      emitStatus?.({ type: 'status', session: makeStatusSummary() })
      expect(chatRefusesTerminalCopy(LOCAL_EXECUTION_HOST_ID, WORKSPACE_ID, SESSION_ID)).toBe(false)
      expect(
        aiVaultSessionCliForkWorktreeId(
          {
            agent: 'claude',
            sessionId: 'provider-1',
            filePath: '/tmp/same-folder/session.jsonl',
            executionHostId: LOCAL_EXECUTION_HOST_ID,
            structuredSession: { sessionId: SESSION_ID, workspaceId: WORKSPACE_ID }
          },
          { worktreeId: WORKSPACE_ID, disabled: false }
        )
      ).toBe(WORKSPACE_ID)

      // A bot on the same host still blocks copy on the older-host fallback.
      expect(
        aiVaultSessionCliForkWorktreeId(
          {
            agent: 'claude',
            sessionId: 'provider-1',
            filePath: '/tmp/same-folder/session.jsonl',
            executionHostId: REMOTE_HOST,
            structuredSession: { sessionId: SESSION_ID, workspaceId: WORKSPACE_ID }
          },
          { worktreeId: WORKSPACE_ID, disabled: false }
        )
      ).toBeNull()
    } finally {
      stop()
    }
  })

  it('updates menu fork item reactively when first status arrives after mount', () => {
    const feed = getStructuredAgentSessionStatusFeed({ kind: 'local' })
    const stop = feed.activate()
    try {
      const { queryByTestId } = render(
        createElement(NativeChatCliForkMenuItems, {
          tab: { id: 'tab-1', worktreeId: WORKSPACE_ID },
          nativeChat: { sessionId: SESSION_ID, agent: 'claude' },
          leadingSeparator: false
        })
      )
      // Hidden until status arrives.
      expect(queryByTestId('cli-fork-menu-item')).toBeNull()

      act(() => {
        emitStatus?.({ type: 'status', session: makeStatusSummary(false) })
      })
      expect(queryByTestId('cli-fork-menu-item')).not.toBeNull()

      act(() => {
        emitStatus?.({ type: 'status', session: makeStatusSummary(true) })
      })
      expect(queryByTestId('cli-fork-menu-item')).toBeNull()
    } finally {
      stop()
    }
  })
})

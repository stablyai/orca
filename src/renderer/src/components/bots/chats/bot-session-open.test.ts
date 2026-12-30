// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'

const mocks = vi.hoisted(() => ({
  activateAndRevealFolderWorkspaceWithOutcome: vi.fn(),
  activateAiVaultStructuredSession: vi.fn(),
  routeBotOpen: vi.fn(),
  focusOpenSessionInTwinRow: vi.fn(),
  fetchFolderWorkspaces: vi.fn(),
  listeners: new Set<(state: Record<string, unknown>, prev: Record<string, unknown>) => void>(),
  state: {
    activeWorktreeId: 'folder:other',
    activeWorkspaceExecutionHostId: 'local',
    activeView: 'terminal',
    groupsByWorktree: {},
    activeGroupIdByWorktree: {},
    unifiedTabsByWorktree: {},
    fetchFolderWorkspaces: () => mocks.fetchFolderWorkspaces()
  }
}))

vi.mock('@/store', () => ({
  useAppStore: {
    getState: () => mocks.state,
    subscribe: (
      listener: (state: Record<string, unknown>, prev: Record<string, unknown>) => void
    ) => {
      mocks.listeners.add(listener)
      return () => mocks.listeners.delete(listener)
    }
  }
}))
vi.mock('@/lib/workspace/activation/worktree-activation', () => ({
  activateAndRevealFolderWorkspaceWithOutcome: mocks.activateAndRevealFolderWorkspaceWithOutcome
}))
vi.mock('@/lib/agent-session/open/activate-ai-vault-structured-session', () => ({
  activateAiVaultStructuredSession: mocks.activateAiVaultStructuredSession
}))
vi.mock('@/lib/workspace/ownership/route-bot-open', () => ({
  isFromOwnerRouting: () => false,
  routeBotOpen: mocks.routeBotOpen
}))
vi.mock('@/lib/agent-session/open/twin-row-session-focus', () => ({
  focusOpenSessionInTwinRow: mocks.focusOpenSessionInTwinRow
}))

import { cancelPendingBotThreadOpen } from '@/lib/agent-session/open/bot-thread-open-lifecycle'
import { watchChatOpenIntent, type ChatOpenIntent } from '@/lib/agent-session/open/chat-open-intent'
import { openBotChatTab } from './bot-session-open'

const PAIRED_HOST: ExecutionHostId = 'runtime:srv-1'
const PAIRED_BOT = { id: 'bot-srv', hostId: PAIRED_HOST, folderWorkspaceId: 'home-srv' }

function switchActiveWorkspace(nextWorktreeId: string): void {
  const prev = { ...mocks.state }
  mocks.state.activeWorktreeId = nextWorktreeId
  for (const listener of mocks.listeners) {
    listener(mocks.state, prev)
  }
}

beforeEach(() => {
  cancelPendingBotThreadOpen()
  mocks.state.activeWorktreeId = 'folder:other'
  mocks.listeners.clear()
  mocks.activateAndRevealFolderWorkspaceWithOutcome.mockReset()
  mocks.activateAiVaultStructuredSession.mockReset().mockResolvedValue(false)
  mocks.routeBotOpen.mockReset().mockReturnValue(false)
  mocks.focusOpenSessionInTwinRow.mockReset().mockReturnValue(false)
  mocks.fetchFolderWorkspaces.mockReset().mockResolvedValue(undefined)
})

afterEach(() => {
  cancelPendingBotThreadOpen()
  vi.restoreAllMocks()
})

describe('openBotChatTab paired home admission intent guard', () => {
  it.each([false, true])(
    'does not mark intent moved when admitHome switches workspaces (missingFirst=%s)',
    async (missingFirst) => {
      if (missingFirst) {
        mocks.activateAndRevealFolderWorkspaceWithOutcome
          .mockReturnValueOnce({ refused: { reason: 'workspace-missing', failureNotified: false } })
          .mockImplementationOnce(() => {
            switchActiveWorkspace('folder:home-srv')
            return { opened: { worktreeId: 'folder:home-srv' } }
          })
      } else {
        mocks.activateAndRevealFolderWorkspaceWithOutcome.mockImplementationOnce(() => {
          switchActiveWorkspace('folder:home-srv')
          return { opened: { worktreeId: 'folder:home-srv' } }
        })
      }

      const intent = watchChatOpenIntent()
      let movedBeforeStop: boolean | undefined
      const wrapped: ChatOpenIntent = {
        ...intent,
        stop: () => {
          if (movedBeforeStop === undefined) {
            movedBeforeStop = intent.moved()
          }
          intent.stop()
        }
      }

      const opened = await openBotChatTab(PAIRED_BOT, 'side-1', wrapped)
      expect(opened).toBe(false)
      expect(movedBeforeStop).toBe(false)
      expect(mocks.listeners.size).toBe(0)
    }
  )
})

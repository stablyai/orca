// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type {
  AgentSessionHistoryPage,
  AgentSessionSubscribeEvent
} from '../../../../shared/agent-session/agent-session-wire'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { TooltipProvider } from '@/components/ui/tooltip'
import { runtimeEnvironment } from '@/runtime/workspace-layout/server/testing/server-layout-frames.test-fixture'
import { useAppStore } from '@/store'
import { makeStructuredChatTab } from '@/store/slices/tabs/tab-group.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import NativeChatView from './NativeChatView'

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), subscribe: vi.fn() }))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  callRuntimeRpc: mocks.rpc
}))
vi.mock('@/runtime/rpc/compatibility/runtime-capability-proof', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  runtimeEnvironmentSupportsCapability: async () => true
}))
vi.mock(
  '@/runtime/native-chat/requests/structured-agent-session-subscriptions',
  async (original) => ({
    ...(await original<Record<string, unknown>>()),
    subscribeStructuredAgentSession: mocks.subscribe
  })
)

const HOST = 'runtime:wsl%3AUbuntu'
const OLD_ROOT = '\\\\wsl.localhost\\Ubuntu\\home\\dev\\repo'
const OLD_KEY = `repo-1::${OLD_ROOT}`

const CURSOR = { epoch: 'epoch-1', sequence: 1 }
const PAGE: AgentSessionHistoryPage = {
  sessionId: 'kept-chat',
  epoch: 'epoch-1',
  fence: 1,
  direction: 'tail',
  items: [
    {
      itemId: 'reply',
      sequence: 1,
      observedAt: 1,
      revision: 1,
      body: {
        kind: 'message',
        role: 'assistant',
        blocks: [{ type: 'text', text: 'See [the notes](notes.md) and src/app.ts.' }]
      }
    }
  ],
  removedItemIds: [],
  submissions: [],
  window: { oldest: CURSOR, newest: CURSOR, nextCursor: CURSOR },
  liveCursor: CURSOR,
  hasOlder: false,
  hasNewer: false,
  working: false
}

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600)
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(800)
  vi.stubGlobal('api', { ui: { get: async () => ({}), onWindowFocusChanged: () => () => {} } })
  mocks.rpc.mockImplementation(async (target, method: string, params) => {
    if (method === 'agentSession.history') {
      return { ok: true, page: PAGE }
    }
    if (method === 'files.pathsExist' && target.environmentId === 'wsl:Ubuntu') {
      return params.relativePaths.map((path: string) => ({ exists: path === 'src/app.ts' }))
    }
    throw new Error('offline')
  })
  mocks.subscribe.mockImplementation(
    async (_target, params, onEvent: (event: AgentSessionSubscribeEvent) => void) => {
      onEvent({ type: 'snapshot', sessionId: params.sessionId, fence: 1, page: PAGE })
      return { unsubscribe: vi.fn() }
    }
  )
  useAppStore.setState({
    wslMovedProjects: [
      {
        kind: 'repo',
        id: 'repo-1',
        displayName: 'repo',
        path: OLD_ROOT,
        distro: 'Ubuntu',
        localChatIds: ['kept-chat']
      }
    ],
    runtimeEnvironments: [
      {
        ...runtimeEnvironment('wsl:Ubuntu', 'r1', 1),
        orcadDeployment: { kind: 'wsl', distro: 'Ubuntu', localPort: 1, remotePort: 2 }
      }
    ],
    repos: [
      {
        id: 'repo-1',
        path: '/home/dev/repo',
        displayName: 'repo',
        badgeColor: '#000',
        addedAt: 0,
        executionHostId: HOST
      }
    ],
    worktreesByRepo: {
      'repo-1': [
        makeWorktree({
          id: 'repo-1::/home/dev/repo',
          repoId: 'repo-1',
          path: '/home/dev/repo',
          hostId: HOST
        })
      ]
    },
    tabsByWorktree: {},
    unifiedTabsByWorktree: {
      [OLD_KEY]: [
        makeStructuredChatTab({ id: 'tab-kept', entityId: 'kept-chat', worktreeId: OLD_KEY })
      ]
    }
  })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it('checks and opens a moved chat’s files on the project’s host', async () => {
  render(
    <TooltipProvider>
      <ConfirmationDialogProvider>
        <NativeChatView
          mode="structured"
          tabId="tab-kept"
          sessionId="kept-chat"
          target={{ kind: 'local' }}
          agent="claude"
          isVisible
          isFocusedGroup
        />
      </ConfirmationDialogProvider>
    </TooltipProvider>
  )
  fireEvent.click(await screen.findByText('the notes'))
  expect(await screen.findByText('/home/dev/repo/notes.md')).toBeTruthy()
  expect((await screen.findByText('src/app.ts')).tagName).toBe('A')
})

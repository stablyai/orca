// @vitest-environment happy-dom
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import {
  pendingCreationOpensNativeChat,
  type PendingWorktreeCreation
} from '@/lib/workspace/creation/pending-worktree-creation'

type FakeAppState = { pendingWorktreeCreations: Record<string, PendingWorktreeCreation> }

const store = vi.hoisted(() => {
  const state: FakeAppState = { pendingWorktreeCreations: {} }
  return { state, listeners: new Set<() => void>() }
})

// `@/store` and `@/store/index` are one module; both specifiers get the same factory.
async function mockAppStoreModule() {
  const { useSyncExternalStore } = await import('react')
  const subscribe = (listener: () => void): (() => void) => {
    store.listeners.add(listener)
    return () => store.listeners.delete(listener)
  }
  const useAppStore = (selector: (state: typeof store.state) => unknown): unknown =>
    useSyncExternalStore(subscribe, () => selector(store.state))
  useAppStore.getState = () => store.state
  return { useAppStore }
}
vi.mock('@/store/index', () => mockAppStoreModule())
vi.mock('@/store', () => mockAppStoreModule())
vi.mock('@/lib/workspace/ownership/visible-account-surface', () => ({
  pendingChatAccountOwner: () => ({ sourceWorktreeId: undefined, hostId: null })
}))
vi.mock('./use-pending-native-chat-options', () => ({
  usePendingNativeChatOptions: () => ({ surface: undefined, snapshot: undefined })
}))
vi.mock('@/components/native-chat/appearance/use-native-chat-store-appearance-style', () => ({
  useNativeChatStoreAppearanceStyle: () => ({})
}))
vi.mock('@/components/native-chat/composer/NativeChatComposer', () => ({
  NativeChatComposer: () => <div data-testid="pending-composer" />
}))
vi.mock('./PendingCreationQueuedMessages', () => ({
  PendingCreationQueuedMessages: () => null
}))
vi.mock('@/lib/workspace/creation/worktree-creation-flow', () => ({
  retryBackgroundWorktreeCreation: vi.fn()
}))

import PendingNativeChatCreation from './PendingNativeChatCreation'

const CREATION_ID = 'creation-1'
const T0 = 1_800_000_000_000

type EntryPatch = Partial<Omit<PendingWorktreeCreation, 'request'>> & {
  agent?: TuiAgent | null
  request?: Partial<PendingWorktreeCreation['request']>
}

function setEntry(patch: EntryPatch): PendingWorktreeCreation {
  const { agent = 'antigravity', request, ...rest } = patch
  const entry: PendingWorktreeCreation = {
    creationId: CREATION_ID,
    phase: 'creating',
    status: 'creating',
    startedAt: T0,
    indeterminate: false,
    loaderVisible: true,
    request: {
      repoId: 'repo-1',
      name: 'ui-fixes',
      setupDecision: 'inherit',
      agent,
      agentLaunchRoute: 'structured-native-chat',
      pendingFirstAgentMessageRename: false,
      note: '',
      startupPlan: null,
      quickPrompt: '',
      quickTelemetry: null,
      ...request
    },
    ...rest
  }
  store.state = { pendingWorktreeCreations: { [CREATION_ID]: entry } }
  for (const listener of store.listeners) {
    listener()
  }
  return entry
}

class FakeResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

beforeEach(() => {
  // The empty state's scroll fades observe their size; layout is irrelevant here.
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  store.state = { pendingWorktreeCreations: {} }
})

// Every agent that can open in Chat mode shares this pending surface: the built-in SDK agents and the ACP ones.
const CHAT_AGENTS: readonly TuiAgent[] = [
  'antigravity',
  'dsh',
  'claude',
  'codex',
  'opencode',
  'copilot',
  'cursor',
  'grok',
  'kiro',
  'goose',
  'cline',
  'droid',
  'devin',
  'kimi',
  'qwen-code',
  'hermes',
  'omp',
  'codebuddy',
  'aug'
]

describe('PendingNativeChatCreation workspace loader', () => {
  it.each(CHAT_AGENTS)('shows the workspace loader for %s before the first message', (agent) => {
    expect(pendingCreationOpensNativeChat(setEntry({ agent }))).toBe(true)
    render(<PendingNativeChatCreation creationId={CREATION_ID} />)
    expect(screen.getByRole('status').textContent).toBe('Creating worktree…')
    // The composer stays usable while the worktree is created.
    expect(screen.getByTestId('pending-composer')).toBeTruthy()
  })

  it('follows each creation phase, including checkout progress and runtime hosts', () => {
    setEntry({ phase: 'preparing' })
    render(<PendingNativeChatCreation creationId={CREATION_ID} />)
    expect(screen.getByRole('status').textContent).toBe('Preparing workspace…')

    act(() => setEntry({ phase: 'fetching' }))
    expect(screen.getByRole('status').textContent).toBe('Fetching base branch…')

    act(() =>
      setEntry({
        phase: 'creating',
        checkoutProgress: { percent: 42, completed: 420, total: 1_000 }
      })
    )
    expect(screen.getByRole('status').textContent).toBe('Checking out files… 42%')
    expect(screen.getByRole('progressbar')).toBeTruthy()

    act(() => setEntry({ indeterminate: true }))
    expect(screen.getByRole('status').textContent).toBe('Setting up your workspace…')
  })

  it('says the chat is opening once the worktree is ready and the launch owns the input', () => {
    setEntry({ chatInputHandedOff: true, chatHandedOffAt: T0 })
    render(<PendingNativeChatCreation creationId={CREATION_ID} />)
    expect(screen.getByRole('status').textContent).toBe('Opening chat…')
  })

  it('hands progress to the steps card once a message is held', () => {
    setEntry({ heldChatMessage: 'fix the sidebar' })
    render(<PendingNativeChatCreation creationId={CREATION_ID} />)
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.getByText('Create worktree')).toBeTruthy()
  })

  it('treats an auto-submit composer prompt as held, so only the steps card shows progress', () => {
    setEntry({ request: { quickPrompt: 'ship it', promptDelivery: 'auto-submit' } })
    render(<PendingNativeChatCreation creationId={CREATION_ID} />)
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.getByText('Create worktree')).toBeTruthy()
  })

  it('shows the failure with Retry instead of a spinner when creation fails', () => {
    setEntry({ status: 'error', error: 'git worktree add failed' })
    render(<PendingNativeChatCreation creationId={CREATION_ID} />)
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.getByText('git worktree add failed')).toBeTruthy()
    expect(screen.getByRole('button', { name: /retry/i })).toBeTruthy()
  })
})

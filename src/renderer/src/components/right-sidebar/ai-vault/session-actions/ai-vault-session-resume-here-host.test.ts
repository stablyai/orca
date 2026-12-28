import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AiVaultSession } from '#shared/ai-vault/contracts/ai-vault-types'

const { getStoreState, resolveStructuredAgentSessionOwner } = vi.hoisted(() => ({
  getStoreState: vi.fn(),
  resolveStructuredAgentSessionOwner: vi.fn()
}))

const closeUnifiedTab = vi.fn()
const dismiss = vi.fn()
const openDesktopStructuredSession = vi.fn()

vi.mock('@/store/index', () => ({ useAppStore: { getState: getStoreState } }))
vi.mock('@/runtime/native-chat/session-ownership/structured-agent-session-owner', () => ({
  resolveStructuredAgentSessionOwner,
  structuredAgentSessionOwnerForTab: (_state: unknown, tab: { executionHostId?: string }) =>
    tab.executionHostId ?? null,
  executionHostIdForStructuredTarget: (target: { kind: string; environmentId?: string }) =>
    target.kind === 'local' ? 'local' : `runtime:${target.environmentId}`
}))
vi.mock('@/lib/agent-session/structured-agent-session-busy', () => ({
  admitStructuredAgentSession: vi.fn(
    (_workspaceId: unknown, _chat: unknown, _key: unknown, run) => {
      run(false, { current: () => true, signal: new AbortController().signal })
      return Promise.resolve()
    }
  )
}))
vi.mock('@/lib/agent-session/open/activate-ai-vault-structured-session', () => ({
  activateAiVaultStructuredSession: vi.fn(),
  openDesktopStructuredSession: (...args: unknown[]) => openDesktopStructuredSession(...args)
}))
vi.mock('@/lib/agent-session/open/chat-open-intent', () => ({
  watchChatOpenIntent: () => ({ moved: () => false, stop: () => undefined })
}))
vi.mock('@/lib/agent-session/resume/history/ai-vault-session-resume-in-chat-launch', () => ({
  resumeAiVaultSessionInNewChat: vi.fn()
}))
vi.mock('@/lib/agent-session/launch/structured-agent-session-launch-failure', () => ({
  structuredLaunchConversationOwner: () => undefined
}))
vi.mock('@/lib/workspace/tabs/unified-tab-anchor-insertion', () => ({
  insertUnifiedTabAfterAnchor: vi.fn()
}))
vi.mock('@/lib/agent-session/structured-agent-session-tab-activation', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  activateStructuredAgentSessionTab: vi.fn(),
  activateStructuredAgentSessionTabOnOwner: vi.fn(),
  activateStructuredAgentSessionById: vi.fn()
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: vi.fn() }))
vi.mock('@/runtime/rpc/targets/runtime-client-target', () => ({
  runtimeTargetForOwnerEnvironment: () => ({ kind: 'local' }),
  toRuntimeWorktreeSelector: (worktreeId: string) => ({ worktreeId }),
  ipcOrRuntimeTargetForHostId: () => null
}))
vi.mock('@/lib/agent-session/structured-agent-session-host-navigation', () => ({
  structuredChatTabActivationParams: vi.fn()
}))
vi.mock('@/lib/pane-manager/pane-focus/focused-pane-rim-flash', () => ({
  flashChatPaneRim: vi.fn()
}))
vi.mock('@/lib/text-input/focus/native-chat-composer-focus-intent', () => ({
  captureNativeChatComposerFocusIntent: () => ({ request: vi.fn(), cancel: vi.fn() }),
  requestNativeChatComposerFocus: vi.fn()
}))
vi.mock('@/i18n/i18n', () => ({
  translate: (_key: string, fallback?: string) => fallback ?? _key
}))

const { resumeAiVaultSessionHere } = await import('./ai-vault-session-resume-here')

const WORKSPACE = 'repo-1::/src/web-app'
const tab = (id: string, executionHostId: string) => ({
  id,
  worktreeId: WORKSPACE,
  contentType: 'agent-session',
  entityId: 'sess-1',
  executionHostId
})

function storeWith(chatHost: string, reopenedHost: string): void {
  getStoreState.mockReturnValue({
    unifiedTabsByWorktree: {
      [WORKSPACE]: [tab('tab-a', chatHost), tab('tab-b', reopenedHost)]
    },
    closeUnifiedTab
  })
}

function rowSession(executionHostId: string): AiVaultSession {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the resume path reads only these fields.
  return {
    id: 'row-1',
    executionHostId,
    agent: 'claude',
    sessionId: 'sess-1',
    title: 'Host B chat',
    structuredSession: { workspaceId: WORKSPACE, sessionId: 'sess-1' }
  } as unknown as AiVaultSession
}

function pickHere() {
  return {
    tabId: 'tab-a',
    workspaceId: WORKSPACE,
    agent: 'claude' as const,
    dismiss,
    confirm: vi.fn()
  }
}

function pick(session: AiVaultSession): false | Promise<void> {
  return resumeAiVaultSessionHere({
    session,
    here: pickHere(),
    actions: {
      canJumpToOriginalPane: false,
      resumeInNewChatWorkspaceId: null
    },
    jump: vi.fn()
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  openDesktopStructuredSession.mockResolvedValue({
    kind: 'opened',
    tab: { id: 'tab-b' },
    target: { worktreeId: WORKSPACE, sessionId: 'sess-1' }
  })
})

describe('resumeAiVaultSessionHere same-chat shortcut', () => {
  it('opens the other host chat whose session id matches this chat', async () => {
    storeWith('host-a', 'host-b')
    const picked = pick(rowSession('host-b'))
    expect(picked).not.toBe(false)
    await picked
    expect(openDesktopStructuredSession).toHaveBeenCalled()
    expect(closeUnifiedTab).toHaveBeenCalledWith('tab-a')
  })

  it('keeps the no-op for the chat hosting the picked conversation', async () => {
    storeWith('host-a', 'host-a')
    const picked = pick(rowSession('host-a'))
    expect(picked).not.toBe(false)
    await picked
    expect(openDesktopStructuredSession).not.toHaveBeenCalled()
    expect(closeUnifiedTab).not.toHaveBeenCalled()
    expect(dismiss).toHaveBeenCalled()
  })
})

import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NativeChatCliForkSubject } from '@/lib/agent-session/resume/cli-fork/native-chat-cli-fork-preparation'
import { runNativeChatCliFork } from './native-chat-cli-fork-run'

const harness = vi.hoisted(() => {
  const sourceTab = {
    id: 'chat-tab',
    worktreeId: 'worktree',
    contentType: 'agent-session',
    entityId: 'session-1'
  }
  const listeners = new Set<() => void>()
  const state = {
    unifiedTabsByWorktree: { worktree: [sourceTab] },
    agentStatusByPaneKey: new Map<string, { state: string; tabId?: string }>(),
    settings: {},
    closeUnifiedTab: vi.fn()
  }
  return {
    listeners,
    sourceTab,
    state,
    // Drives the real agentTabIsWorking predicate: only a working row for this tab blocks.
    setWorking(tabId: string | null) {
      state.agentStatusByPaneKey = new Map(
        tabId ? [[`pane:${tabId}`, { state: 'working', tabId }]] : []
      )
    },
    launch: vi.fn(),
    wait: vi.fn(),
    retire: vi.fn(),
    toastInfo: vi.fn(),
    toastError: vi.fn(),
    notifyFailure: vi.fn(),
    rememberOrigin: vi.fn()
  }
})

vi.mock('@/store/index', () => ({
  useAppStore: {
    getState: () => harness.state,
    subscribe: (listener: () => void) => {
      harness.listeners.add(listener)
      return () => harness.listeners.delete(listener)
    }
  }
}))
vi.mock('sonner', () => ({ toast: { info: harness.toastInfo, error: harness.toastError } }))
vi.mock('@/runtime/errors/ipc-error', () => ({
  readIpcErrorMessage: (error: Error) => error.message
}))

vi.mock('@/lib/agent-session/resume/cli-fork/native-chat-cli-fork-preparation', () => ({
  prepareNativeChatCliFork: async () => ({ session: { agent: 'jcode' }, copied: true })
}))
vi.mock('@/lib/agent-session/resume/cli-fork/native-chat-cli-fork-origins', () => ({
  rememberBoundedNativeChatCliForkOrigin: harness.rememberOrigin,
  takeNativeChatCliForkOrigin: vi.fn()
}))
vi.mock('@/lib/agent-session/resume/history/ai-vault-session-fork-startup', () => ({
  buildAiVaultCliForkStartupForWorktree: () => ({ command: 'jcode --resume child' }),
  captureAiVaultCliForkOwner: () => null,
  readAiVaultCliForkLaunchSettings: async () => ({})
}))
vi.mock('@/lib/agent-session/resume/history/launch-ai-vault-session-and-reveal', () => ({
  launchAiVaultSessionAndReveal: harness.launch,
  retireAiVaultSessionDestination: harness.retire,
  waitForAiVaultTerminalStartup: harness.wait
}))
vi.mock('../../right-sidebar/ai-vault/session-actions/ai-vault-session-launch-feedback', () => ({
  notifyAiVaultSessionPreparationFailure: harness.notifyFailure
}))
vi.mock('../../right-sidebar/ai-vault/session-actions/ai-vault-session-cli-fork', () => ({
  describeAiVaultCliForkFailure: (message: string) => message
}))
vi.mock('@/runtime/web-session-tabs-sync/identity/web-runtime-session-environment', () => ({
  matchesWebSessionIntentOwner: () => true
}))
vi.mock('@/runtime/rpc/environment-revisions/runtime-environment-revision', () => ({
  onRuntimeEnvironmentsRetired: () => () => {},
  onRuntimeEnvironmentRevisionsChanged: () => () => {}
}))
vi.mock('./tab-session-history-switch', () => ({
  resolveNativeChatCliForkIdentity: () => ({
    workspaceId: 'worktree',
    sessionId: 'session-1',
    executionHostScope: 'local'
  })
}))
vi.mock('@/i18n/i18n', () => ({
  translate: (_key: string, fallback: string) => fallback
}))
vi.mock('@/lib/agent-session/open/activate-ai-vault-structured-session', () => ({
  openDesktopStructuredSession: vi.fn()
}))
vi.mock('@/lib/agent-session/launch/structured-agent-session-launch-draft', () => ({
  moveStructuredAgentLaunchDraft: vi.fn()
}))
vi.mock('@/components/native-chat/drafts/native-chat-draft-scope', () => ({
  structuredAgentSessionDraftScopeKey: vi.fn()
}))

const subject: NativeChatCliForkSubject = {
  kind: 'chat',
  workspaceId: 'worktree',
  sessionId: 'session-1',
  request: {
    scopePaths: [],
    executionHostScope: 'local',
    sessionLimit: 'unlimited'
  }
}
const tab = { id: 'chat-tab', worktreeId: 'worktree' }

beforeEach(() => {
  harness.setWorking(null)
  harness.listeners.clear()
  harness.state.unifiedTabsByWorktree = { worktree: [harness.sourceTab] }
  harness.state.closeUnifiedTab.mockReset()
  harness.launch.mockReset()
  harness.wait.mockReset()
  harness.retire.mockReset()
  harness.toastInfo.mockReset()
  harness.toastError.mockReset()
  harness.notifyFailure.mockReset()
  harness.rememberOrigin.mockReset()
  harness.launch.mockResolvedValue({ kind: 'local', tabId: 'terminal-tab' })
  harness.wait.mockResolvedValue(true)
})

describe('runNativeChatCliFork', () => {
  it('reports a busy source before checking its identity', async () => {
    harness.setWorking('chat-tab')
    const onComplete = vi.fn()

    await runNativeChatCliFork({ subject, tab, agent: 'jcode', onComplete })

    expect(harness.toastInfo).toHaveBeenCalled()
    expect(onComplete).toHaveBeenCalled()
    expect(harness.launch).not.toHaveBeenCalled()
  })

  it('closes the source after a confirmed local startup', async () => {
    await runNativeChatCliFork({ subject, tab, agent: 'jcode' })

    expect(harness.launch).toHaveBeenCalled()
    expect(harness.wait).toHaveBeenCalledWith('terminal-tab', 'worktree')
    expect(harness.state.closeUnifiedTab).toHaveBeenCalledWith('chat-tab')
    expect(harness.retire).not.toHaveBeenCalled()
  })

  it('keeps the source and retires the destination when a turn starts and finishes during launch', async () => {
    harness.launch.mockImplementation(async () => {
      harness.setWorking('chat-tab')
      harness.listeners.forEach((listener) => listener())
      harness.setWorking(null)
      return { kind: 'local', tabId: 'terminal-tab' }
    })

    await runNativeChatCliFork({ subject, tab, agent: 'jcode' })

    expect(harness.retire).toHaveBeenCalled()
    expect(harness.state.closeUnifiedTab).not.toHaveBeenCalled()
  })

  it('retires the destination when the local terminal never starts', async () => {
    harness.wait.mockResolvedValue(false)

    await runNativeChatCliFork({ subject, tab, agent: 'jcode' })

    expect(harness.retire).toHaveBeenCalled()
    expect(harness.toastError).toHaveBeenCalled()
    expect(harness.state.closeUnifiedTab).not.toHaveBeenCalled()
  })

  it('ignores a working turn on another tab', async () => {
    harness.setWorking('other-tab')

    await runNativeChatCliFork({ subject, tab, agent: 'jcode' })

    expect(harness.launch).toHaveBeenCalled()
    expect(harness.state.closeUnifiedTab).toHaveBeenCalledWith('chat-tab')
    expect(harness.toastInfo).not.toHaveBeenCalled()
  })
})

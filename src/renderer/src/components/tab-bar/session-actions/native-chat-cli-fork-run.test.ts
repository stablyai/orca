import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => {
  const sourceTab = {
    id: 'chat-tab',
    worktreeId: 'worktree',
    contentType: 'agent-session',
    entityId: 'session-1'
  }
  const listeners = new Set<() => void>()
  return {
    working: false,
    listeners,
    sourceTab,
    state: {
      unifiedTabsByWorktree: { worktree: [sourceTab] },
      agentStatusByPaneKey: new Map(),
      settings: {},
      closeUnifiedTab: vi.fn()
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
    getState: () => h.state,
    subscribe: (listener: () => void) => {
      h.listeners.add(listener)
      return () => h.listeners.delete(listener)
    }
  }
}))
vi.mock('sonner', () => ({ toast: { info: h.toastInfo, error: h.toastError } }))
vi.mock('@/runtime/errors/ipc-error', () => ({
  readIpcErrorMessage: (error: Error) => error.message
}))
vi.mock('../../../../../shared/agent-session/view/agent-handoff-activity', () => ({
  agentTabIsWorking: () => h.working
}))
vi.mock('@/lib/agent-session/resume/cli-fork/native-chat-cli-fork-preparation', () => ({
  prepareNativeChatCliFork: async () => ({ session: { agent: 'jcode' }, copied: true })
}))
vi.mock('@/lib/agent-session/resume/cli-fork/native-chat-cli-fork-origins', () => ({
  rememberBoundedNativeChatCliForkOrigin: h.rememberOrigin,
  takeNativeChatCliForkOrigin: vi.fn()
}))
vi.mock('@/lib/agent-session/resume/history/ai-vault-session-fork-startup', () => ({
  buildAiVaultCliForkStartupForWorktree: () => ({ command: 'jcode --resume child' }),
  captureAiVaultCliForkOwner: () => null,
  readAiVaultCliForkLaunchSettings: async () => ({})
}))
vi.mock('@/lib/agent-session/resume/history/launch-ai-vault-session-and-reveal', () => ({
  launchAiVaultSessionAndReveal: h.launch,
  retireAiVaultSessionLaunch: h.retire,
  waitForAiVaultTerminalStartup: h.wait
}))
vi.mock('../../right-sidebar/ai-vault/session-actions/ai-vault-session-launch-feedback', () => ({
  notifyAiVaultSessionPreparationFailure: h.notifyFailure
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

import { runNativeChatCliFork } from './native-chat-cli-fork-run'
import type { NativeChatCliForkSubject } from '@/lib/agent-session/resume/cli-fork/native-chat-cli-fork-preparation'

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
  h.working = false
  h.listeners.clear()
  h.state.unifiedTabsByWorktree = { worktree: [h.sourceTab] }
  h.state.closeUnifiedTab.mockReset()
  h.launch.mockReset()
  h.wait.mockReset()
  h.retire.mockReset()
  h.toastInfo.mockReset()
  h.toastError.mockReset()
  h.notifyFailure.mockReset()
  h.rememberOrigin.mockReset()
  h.launch.mockResolvedValue({ kind: 'local', tabId: 'terminal-tab' })
  h.wait.mockResolvedValue(true)
})

describe('runNativeChatCliFork', () => {
  it('reports a busy source before checking its identity', async () => {
    h.working = true
    const onComplete = vi.fn()

    await runNativeChatCliFork({ subject, tab, agent: 'jcode', onComplete })

    expect(h.toastInfo).toHaveBeenCalled()
    expect(onComplete).toHaveBeenCalled()
    expect(h.launch).not.toHaveBeenCalled()
  })

  it('closes the source after a confirmed local startup', async () => {
    await runNativeChatCliFork({ subject, tab, agent: 'jcode' })

    expect(h.launch).toHaveBeenCalled()
    expect(h.wait).toHaveBeenCalledWith('terminal-tab', 'worktree')
    expect(h.state.closeUnifiedTab).toHaveBeenCalledWith('chat-tab')
    expect(h.retire).not.toHaveBeenCalled()
  })

  it('keeps the source and retires the destination when a turn starts and finishes during launch', async () => {
    h.launch.mockImplementation(async () => {
      h.working = true
      h.listeners.forEach((listener) => listener())
      h.working = false
      return { kind: 'local', tabId: 'terminal-tab' }
    })

    await runNativeChatCliFork({ subject, tab, agent: 'jcode' })

    expect(h.retire).toHaveBeenCalled()
    expect(h.state.closeUnifiedTab).not.toHaveBeenCalled()
  })

  it('retires the destination when the local terminal never starts', async () => {
    h.wait.mockResolvedValue(false)

    await runNativeChatCliFork({ subject, tab, agent: 'jcode' })

    expect(h.retire).toHaveBeenCalled()
    expect(h.toastError).toHaveBeenCalled()
    expect(h.state.closeUnifiedTab).not.toHaveBeenCalled()
  })
})

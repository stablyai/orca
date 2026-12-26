import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'

const activateAiVaultStructuredSession = vi.fn()
const openDesktopStructuredSession = vi.fn()
const admitStructuredAgentSession = vi.fn()
const closeUnifiedTab = vi.fn()

vi.mock('@/lib/agent-session/open/activate-ai-vault-structured-session', () => ({
  activateAiVaultStructuredSession: (...args: unknown[]) =>
    activateAiVaultStructuredSession(...args),
  openDesktopStructuredSession: (...args: unknown[]) => openDesktopStructuredSession(...args)
}))

vi.mock('@/lib/agent-session/structured-agent-session-busy', () => ({
  admitStructuredAgentSession: (...args: unknown[]) => admitStructuredAgentSession(...args)
}))

vi.mock('@/lib/agent-session/resume/history/ai-vault-session-resume-in-chat-launch', () => ({
  resumeAiVaultSessionInNewChat: vi.fn()
}))

vi.mock('@/lib/agent-session/launch/structured-agent-session-launch-failure', () => ({
  structuredLaunchConversationOwner: vi.fn()
}))

vi.mock('@/store/index', () => ({
  useAppStore: {
    getState: () => ({
      unifiedTabsByWorktree: {},
      closeUnifiedTab
    }),
    subscribe: vi.fn(() => () => {})
  }
}))

import { resumeAiVaultSessionHere, type AiVaultResumeHere } from './ai-vault-session-resume-here'

function makeSession(overrides: Partial<AiVaultSession> = {}): AiVaultSession {
  return {
    id: 'claude:conv-1',
    agent: 'claude',
    sessionId: 'conv-1',
    filePath: '/tmp/claude/conv-1.jsonl',
    cwd: '/tmp/folder-project',
    title: 'Prior chat',
    updatedAt: 1,
    createdAt: 1,
    messageCount: 2,
    executionHostId: 'local',
    structuredSession: {
      sessionId: 'orca-chat-1',
      workspaceId: 'repo-1::/tmp/folder-project::workspace:removed-1'
    },
    ...overrides
  }
}

function makeHere(overrides: Partial<AiVaultResumeHere> = {}): AiVaultResumeHere {
  return {
    tabId: 'tab-here',
    workspaceId: 'repo-1::/tmp/folder-project',
    agent: 'claude',
    dismiss: vi.fn(),
    confirm: vi.fn().mockResolvedValue(true),
    ...overrides
  }
}

describe('resumeAiVaultSessionHere', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('reveals a closed structured chat from another workspace without replacing here and dismisses when opened', async () => {
    activateAiVaultStructuredSession.mockResolvedValue(true)
    const session = makeSession()
    const here = makeHere()

    const outcome = resumeAiVaultSessionHere({
      session,
      here,
      actions: { canJumpToOriginalPane: false, resumeInNewChatWorkspaceId: null },
      jump: vi.fn()
    })

    expect(outcome).toBeInstanceOf(Promise)
    await outcome

    expect(activateAiVaultStructuredSession).toHaveBeenCalledTimes(1)
    expect(activateAiVaultStructuredSession).toHaveBeenCalledWith(session)
    expect(here.dismiss).toHaveBeenCalledTimes(1)
    expect(admitStructuredAgentSession).not.toHaveBeenCalled()
    expect(closeUnifiedTab).not.toHaveBeenCalled()
  })

  it('delegates a structured chat whose workspace was removed to reveal and keeps the picker open on refusal', async () => {
    activateAiVaultStructuredSession.mockResolvedValue(false)
    const session = makeSession()
    const here = makeHere()

    const outcome = resumeAiVaultSessionHere({
      session,
      here,
      actions: { canJumpToOriginalPane: false, resumeInNewChatWorkspaceId: null },
      jump: vi.fn()
    })

    expect(outcome).toBeInstanceOf(Promise)
    await outcome

    expect(activateAiVaultStructuredSession).toHaveBeenCalledTimes(1)
    expect(activateAiVaultStructuredSession).toHaveBeenCalledWith(session)
    expect(here.dismiss).not.toHaveBeenCalled()
    expect(admitStructuredAgentSession).not.toHaveBeenCalled()
  })

  it('still returns false for a closed chat belonging to a different agent', () => {
    const session = makeSession({ agent: 'codex' })
    const here = makeHere({ agent: 'claude' })

    const outcome = resumeAiVaultSessionHere({
      session,
      here,
      actions: { canJumpToOriginalPane: false, resumeInNewChatWorkspaceId: null },
      jump: vi.fn()
    })

    expect(outcome).toBe(false)
    expect(activateAiVaultStructuredSession).not.toHaveBeenCalled()
    expect(here.dismiss).not.toHaveBeenCalled()
  })

  it('replaces here in place when the picked structured chat belongs to the same workspace', async () => {
    openDesktopStructuredSession.mockResolvedValue({ kind: 'failed', failure: { reason: 'gone' } })
    const session = makeSession({
      structuredSession: {
        sessionId: 'orca-chat-same-ws',
        workspaceId: 'repo-1::/tmp/folder-project'
      }
    })
    const here = makeHere()

    const outcome = resumeAiVaultSessionHere({
      session,
      here,
      actions: { canJumpToOriginalPane: false, resumeInNewChatWorkspaceId: null },
      jump: vi.fn()
    })

    expect(outcome).toBeInstanceOf(Promise)
    await outcome

    expect(openDesktopStructuredSession).toHaveBeenCalledTimes(1)
    expect(activateAiVaultStructuredSession).not.toHaveBeenCalled()
  })
})

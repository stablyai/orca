import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  agentSessionRefusalError,
  readAgentSessionRefusalReference
} from '../../../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { StructuredAgentSessionCreateRefusalError } from '@/lib/agent-session/launch/structured-agent-session-launch-errors'
import { resumeAiVaultSessionInNewChat } from './ai-vault-session-resume-in-chat-launch'

const toastError = vi.hoisted(() => vi.fn())
const closeUnifiedTab = vi.hoisted(() => vi.fn())
const activateStructuredSession = vi.hoisted(() => vi.fn<() => Promise<boolean>>())
const beginProvisionalLaunch = vi.hoisted(() => vi.fn())
const launchOwner = vi.hoisted(() => vi.fn())

vi.mock('sonner', () => ({
  toast: { error: toastError }
}))

vi.mock('@/store/index', () => ({
  useAppStore: {
    getState: () => ({
      activeWorktreeId: 'ws-1',
      activeWorkspaceExecutionHostId: 'local',
      activeView: 'workspace',
      worktreeNavHistory: [],
      worktreeNavHistoryIndex: 0,
      closeUnifiedTab
    })
  }
}))

vi.mock('@/lib/workspace/ownership/owner-agent-action', () => ({
  agentActionSender: () => null
}))

vi.mock('@/lib/agent-session/launch/structured-agent-session-host-admission', () => ({
  admitStructuredLaunchOnHost: vi.fn(async () => ({ kind: 'admitted' }))
}))

vi.mock('@/lib/agent-session/open/activate-ai-vault-structured-session', () => ({
  activateAiVaultStructuredSession: activateStructuredSession
}))

vi.mock('@/lib/agent-session/structured-agent-session-provisional-tab', () => ({
  beginStructuredAgentSessionProvisionalLaunch: beginProvisionalLaunch,
  structuredLaunchOwner: launchOwner
}))

vi.mock('@/lib/workspace/activation/worktree-agent-activation-gate', () => ({
  workspaceHasSleepingAgentSessions: () => false
}))

function refusalFromHostError(error: Error): StructuredAgentSessionCreateRefusalError {
  const refusal = 'refusal' in error ? readAgentSessionRefusalReference(error.refusal) : undefined
  return new StructuredAgentSessionCreateRefusalError(
    refusal?.code ?? error.message,
    refusal?.code ?? error.message,
    refusal
  )
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}

describe('Session History resume in new chat ownership refusal recovery', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    launchOwner.mockReturnValue({
      executionHostId: 'local',
      target: { kind: 'local' }
    })
  })

  it('reopens the closed owning chat and drops the failed provisional tab on agent_session_ownership_unknown', async () => {
    const hostError = agentSessionRefusalError('agent_session_ownership_unknown', {
      reason: 'conversationHeldElsewhere',
      owner: { sessionId: 'closed-chat-1', workspaceId: 'ws-1' }
    })
    const refusalError = refusalFromHostError(hostError)
    expect(refusalError.code).toBe('agent_session_ownership_unknown')

    let droppedBeforeOpen = false
    activateStructuredSession.mockImplementationOnce(async () => {
      droppedBeforeOpen = closeUnifiedTab.mock.calls.length > 0
      return true
    })
    beginProvisionalLaunch.mockImplementationOnce(
      (args: { onTabOpenSettled?: (tabId: string | null) => void }) => {
        args.onTabOpenSettled?.('provisional-tab-1')
        return {
          sessionId: null,
          tab: null,
          settlement: Promise.resolve({ kind: 'failed' as const, error: refusalError }),
          cancel: vi.fn()
        }
      }
    )

    await resumeAiVaultSessionInNewChat(
      { executionHostId: 'local', sessionId: 'claude-session-1', prepared: true },
      'claude',
      'ws-1',
      'req-1'
    )
    await flushMicrotasks()

    expect(activateStructuredSession).toHaveBeenCalledWith(
      { structuredSession: { sessionId: 'closed-chat-1', workspaceId: 'ws-1' } },
      undefined,
      { kind: 'local' }
    )
    expect(droppedBeforeOpen).toBe(false)
    expect(closeUnifiedTab).toHaveBeenCalledWith('provisional-tab-1')
    expect(toastError).not.toHaveBeenCalled()
  })

  it('focuses a live owning chat and drops the failed provisional tab on agent_session_conflict', async () => {
    const hostError = agentSessionRefusalError('agent_session_conflict', {
      reason: 'conversationHeldElsewhere',
      owner: { sessionId: 'open-chat-1', workspaceId: 'ws-1' }
    })
    const refusalError = refusalFromHostError(hostError)
    expect(refusalError.code).toBe('agent_session_conflict')

    activateStructuredSession.mockResolvedValueOnce(true)
    beginProvisionalLaunch.mockImplementationOnce(
      (args: { onTabOpenSettled?: (tabId: string | null) => void }) => {
        args.onTabOpenSettled?.('provisional-tab-2')
        return {
          sessionId: null,
          tab: null,
          settlement: Promise.resolve({ kind: 'failed' as const, error: refusalError }),
          cancel: vi.fn()
        }
      }
    )

    await resumeAiVaultSessionInNewChat(
      { executionHostId: 'local', sessionId: 'claude-session-1', prepared: true },
      'claude',
      'ws-1',
      'req-2'
    )
    await flushMicrotasks()

    expect(activateStructuredSession).toHaveBeenCalledWith(
      { structuredSession: { sessionId: 'open-chat-1', workspaceId: 'ws-1' } },
      undefined,
      { kind: 'local' }
    )
    expect(closeUnifiedTab).toHaveBeenCalledWith('provisional-tab-2')
    expect(toastError).not.toHaveBeenCalled()
  })

  it('keeps the failed provisional tab when opening the owning chat fails', async () => {
    const refusalError = refusalFromHostError(
      agentSessionRefusalError('agent_session_ownership_unknown', {
        reason: 'conversationHeldElsewhere',
        owner: { sessionId: 'closed-chat-1', workspaceId: 'ws-1' }
      })
    )
    activateStructuredSession.mockResolvedValueOnce(false)
    beginProvisionalLaunch.mockImplementationOnce(
      (args: { onTabOpenSettled?: (tabId: string | null) => void }) => {
        args.onTabOpenSettled?.('provisional-tab-3')
        return {
          sessionId: null,
          tab: null,
          settlement: Promise.resolve({ kind: 'failed' as const, error: refusalError }),
          cancel: vi.fn()
        }
      }
    )

    await resumeAiVaultSessionInNewChat(
      { executionHostId: 'local', sessionId: 'claude-session-1', prepared: true },
      'claude',
      'ws-1',
      'req-3'
    )
    await flushMicrotasks()

    expect(activateStructuredSession).toHaveBeenCalledOnce()
    expect(closeUnifiedTab).not.toHaveBeenCalled()
    expect(toastError).not.toHaveBeenCalled()
  })

  it('shows the ownership conflict toast instead of the generic failure when ownership_unknown names no owner', async () => {
    const refusalError = refusalFromHostError(
      agentSessionRefusalError('agent_session_ownership_unknown', {
        reason: 'ownerUnproven'
      })
    )
    beginProvisionalLaunch.mockImplementationOnce(() => ({
      sessionId: null,
      tab: null,
      settlement: Promise.resolve({ kind: 'failed' as const, error: refusalError }),
      cancel: vi.fn()
    }))

    await resumeAiVaultSessionInNewChat(
      { executionHostId: 'local', sessionId: 'claude-session-1', prepared: true },
      'claude',
      'ws-1',
      'req-4'
    )
    await flushMicrotasks()

    expect(activateStructuredSession).not.toHaveBeenCalled()
    expect(toastError).toHaveBeenCalledWith('Another chat is already holding this conversation.')
  })

  it('keeps terminal exit guidance when conflict has conversationHeldElsewhere and no chat owner', async () => {
    const refusalError = refusalFromHostError(
      agentSessionRefusalError('agent_session_conflict', {
        reason: 'conversationHeldElsewhere'
      })
    )
    beginProvisionalLaunch.mockImplementationOnce(() => ({
      sessionId: null,
      tab: null,
      settlement: Promise.resolve({ kind: 'failed' as const, error: refusalError }),
      cancel: vi.fn()
    }))

    await resumeAiVaultSessionInNewChat(
      { executionHostId: 'local', sessionId: 'claude-session-1', prepared: true },
      'claude',
      'ws-1',
      'req-5'
    )
    await flushMicrotasks()

    expect(activateStructuredSession).not.toHaveBeenCalled()
    expect(toastError).toHaveBeenCalledWith(expect.stringContaining('Claude'))
    expect(toastError).not.toHaveBeenCalledWith('Could not resume this session in a new chat.')
  })
})

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { launchAiVaultSessionAndReveal } from './launch-ai-vault-session-and-reveal'

const launchMock = vi.fn()
const toastError = vi.fn()

vi.mock('./launch-ai-vault-session', () => ({
  launchAiVaultSessionInNewTab: (...args: unknown[]) => launchMock(...args)
}))
vi.mock('sonner', () => ({ toast: { error: (...args: unknown[]) => toastError(...args) } }))
vi.mock('@/store/index', () => ({
  useAppStore: {
    getState: () => ({ activeWorktreeId: 'worktree' }),
    subscribe: () => () => {}
  }
}))
vi.mock(
  '@/components/right-sidebar/ai-vault/session-actions/ai-vault-session-resume-in-chat-launch',
  () => ({ activateAiVaultResumeWorkspace: vi.fn() })
)
vi.mock(
  '@/components/right-sidebar/ai-vault/session-actions/ai-vault-session-launch-feedback',
  () => ({ notifyAiVaultSessionQueued: vi.fn() })
)
vi.mock('@/components/right-sidebar/ai-vault/session-list/ai-vault-session-filters', () => ({}))
vi.mock('../../../../../../shared/ai-vault/session-display/ai-vault-session-filters', () => ({
  agentLabel: (agent: string) => agent
}))
vi.mock('@/i18n/i18n', () => ({ translate: (_key: string, fallback: string) => fallback }))

const args = { agent: 'jcode' as const, worktreeId: 'worktree', command: 'jcode --resume child' }

beforeEach(() => {
  launchMock.mockReset()
  toastError.mockReset()
})

describe('launchAiVaultSessionAndReveal', () => {
  it('returns the local tab id', async () => {
    launchMock.mockReturnValue({ tabId: 'local-tab' })

    await expect(launchAiVaultSessionAndReveal(args)).resolves.toEqual({
      kind: 'local',
      tabId: 'local-tab'
    })
  })

  it('returns a remote success with the mirrored tab when the host created it', async () => {
    launchMock.mockReturnValue({
      tabId: null,
      runtimeLaunch: Promise.resolve({ status: 'created', mirroredTabId: 'remote-tab' })
    })

    await expect(launchAiVaultSessionAndReveal(args)).resolves.toEqual({
      kind: 'remote',
      tabId: 'remote-tab'
    })
  })

  it('returns a remote success without a mirrored tab when the host did not name one', async () => {
    launchMock.mockReturnValue({
      tabId: null,
      runtimeLaunch: Promise.resolve({ status: 'created' })
    })

    await expect(launchAiVaultSessionAndReveal(args)).resolves.toEqual({
      kind: 'remote',
      tabId: null
    })
  })

  it('does not report a failed remote launch as a successful handoff', async () => {
    launchMock.mockReturnValue({
      tabId: null,
      runtimeLaunch: Promise.resolve({ status: 'failed', message: 'host refused' })
    })

    await expect(launchAiVaultSessionAndReveal(args)).resolves.toEqual({ kind: 'failed' })
    expect(toastError).toHaveBeenCalled()
  })
})

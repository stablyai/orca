import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  launchAiVaultSessionAndReveal,
  retireAiVaultSessionDestination
} from './launch-ai-vault-session-and-reveal'

const launchMock = vi.fn()
const toastError = vi.fn()
const closeRemoteTab = vi.fn()
const closeUnifiedTab = vi.fn()

vi.mock('./launch-ai-vault-session', () => ({
  launchAiVaultSessionInNewTab: (...args: unknown[]) => launchMock(...args)
}))
vi.mock('sonner', () => ({ toast: { error: (...args: unknown[]) => toastError(...args) } }))
vi.mock('@/store/index', () => ({
  useAppStore: {
    getState: () => ({ activeWorktreeId: 'worktree', closeUnifiedTab }),
    subscribe: () => () => {}
  }
}))
vi.mock('@/runtime/web-session-tabs-sync/actions/web-runtime-session-tab-lifecycle', () => ({
  closeWebRuntimeSessionTab: (...args: unknown[]) => closeRemoteTab(...args)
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
  closeRemoteTab.mockReset()
  closeRemoteTab.mockResolvedValue('applied')
  closeUnifiedTab.mockReset()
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

  it('keeps the host tab identity when the mirror has not arrived', async () => {
    launchMock.mockReturnValue({
      tabId: null,
      runtimeLaunch: Promise.resolve({
        status: 'created',
        hostTabId: 'host-tab',
        environmentId: 'environment'
      })
    })

    await expect(launchAiVaultSessionAndReveal(args)).resolves.toEqual({
      kind: 'remote',
      tabId: null,
      hostTabId: 'host-tab',
      environmentId: 'environment'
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

describe('retireAiVaultSessionDestination', () => {
  it('retires a remote destination by host id before its mirror arrives', async () => {
    await retireAiVaultSessionDestination(
      {
        kind: 'remote',
        tabId: 'remote-tab',
        hostTabId: 'host-tab',
        environmentId: 'environment'
      },
      'worktree'
    )
    expect(closeRemoteTab).toHaveBeenCalledWith({
      worktreeId: 'worktree',
      tabId: 'host-tab',
      environmentId: 'environment',
      reason: 'user',
      force: true
    })
    expect(closeUnifiedTab).not.toHaveBeenCalled()
  })

  it('falls back to the mirrored tab when the host close fails', async () => {
    closeRemoteTab.mockResolvedValue('failed')
    await retireAiVaultSessionDestination(
      { kind: 'remote', tabId: 'remote-tab', hostTabId: 'host-tab' },
      'worktree'
    )
    expect(closeUnifiedTab).toHaveBeenCalledWith('remote-tab', {
      recordInteraction: false,
      preserveWorktreeSelection: true
    })
  })

  it('retires a local destination through its tab', async () => {
    await retireAiVaultSessionDestination({ kind: 'local', tabId: 'local-tab' }, 'worktree')
    expect(closeUnifiedTab).toHaveBeenCalledWith('local-tab', {
      recordInteraction: false,
      preserveWorktreeSelection: true
    })
    expect(closeRemoteTab).not.toHaveBeenCalled()
  })
})

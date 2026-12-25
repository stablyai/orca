// @vitest-environment happy-dom
// Under a WSL runtime, Install skill copies the setup command; a failed copy shows the
// copy-failure toast and keeps the button instead of opening the setup terminal.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CLIPBOARD_TEXT_WRITE_TOO_LARGE_ERROR } from '../../../../../../shared/clipboard/clipboard-text'

const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  message: vi.fn()
}))
vi.mock('sonner', () => ({ toast }))
vi.mock('@/hooks/skills/runtime/use-onboarding-skill-runtime', () => ({
  useOnboardingSkillRuntime: () => ({
    setupKey: 'wsl:Ubuntu',
    agentRuntime: { runtime: 'wsl', wslDistro: 'Ubuntu', label: 'Ubuntu' },
    bundledSkillTarget: null,
    installDisabledReason: null
  })
}))
vi.mock('@/hooks/skills/installation/use-bundled-skill-install', () => ({
  bundledSkillInstallNeedsAttention: () => false,
  useBundledSkillInstall: () => ({ state: { kind: 'idle' }, ready: true, install: vi.fn() })
}))
vi.mock('@/hooks/skills/installation/use-bundled-skill-install-action', () => ({
  useBundledSkillInstallAction: () => ({ kind: 'run' })
}))
vi.mock('../../../skills/setup/BundledSkillInstallStatus', () => ({
  BundledSkillInstallStatus: () => null
}))
vi.mock('../../../skills/setup/BundledSkillReplaceHint', () => ({
  BundledSkillReplaceHint: ({ children }: { children: React.ReactNode }) => children
}))
vi.mock('../../../onboarding/onboarding-feature-setup', () => ({
  onboardingFeatureSetupRunTelemetry: () => null,
  runOnboardingFeatureSetup: async () => ({ skillNames: ['orca-cli'], warnings: [] })
}))
vi.mock('../../../onboarding/FeatureSetupInlineTerminal', () => ({
  FeatureSetupInlineTerminal: ({ command }: { command: string }) => (
    <div data-testid="wsl-setup-terminal">{command}</div>
  )
}))
vi.mock('../FeatureWallSetupWorkflowActions', () => ({
  promptForSetupGuideProject: vi.fn(),
  useSetupTargetWorktree: () => null
}))
vi.mock('@/store/slices/runtime-status/views/use-runtime-status-view', () => ({
  useAppStoreWithHostStatuses: () => false
}))
vi.mock('@/store/actions', () => ({ appStoreActions: { recordFeatureInteraction: vi.fn() } }))

import { BrowserAction } from './FeatureWallBrowserAction'

const writeClipboardText = vi.fn<(text: string) => Promise<void>>()

async function install(): Promise<void> {
  vi.stubGlobal('api', { ...window.api, ui: { writeClipboardText } })
  render(<BrowserAction done />)
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Install skill' }))
  })
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('Feature Wall browser skill install under WSL', () => {
  it('opens the setup terminal once the command is copied', async () => {
    writeClipboardText.mockResolvedValue()
    await install()
    expect(writeClipboardText).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('wsl-setup-terminal').textContent).toContain('orca-cli')
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('shows the copy-failure toast and stays on the button when the copy fails', async () => {
    writeClipboardText.mockRejectedValue(
      new Error(
        `Error invoking remote method 'clipboard:writeText': Error: ${CLIPBOARD_TEXT_WRITE_TOO_LARGE_ERROR}`
      )
    )
    await install()
    expect(toast.error).toHaveBeenCalledTimes(1)
    expect(toast.error).toHaveBeenCalledWith("Couldn't copy", {
      description: 'The text is too large to copy.'
    })
    expect(screen.queryByTestId('wsl-setup-terminal')).toBeNull()
    expect(screen.getByRole('button', { name: 'Install skill' })).toHaveProperty('disabled', false)
  })
})

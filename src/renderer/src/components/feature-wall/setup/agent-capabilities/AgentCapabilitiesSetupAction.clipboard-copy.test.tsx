// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CLIPBOARD_TEXT_WRITE_TOO_LARGE_ERROR } from '../../../../../../shared/clipboard/clipboard-text'

const {
  toastSuccess,
  toastError,
  toastWarning,
  toastMessage,
  writeClipboardText,
  runOnboardingFeatureSetup,
  recordFeatureInteraction,
  track
} = vi.hoisted(() => ({
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  toastWarning: vi.fn(),
  toastMessage: vi.fn(),
  writeClipboardText: vi.fn<(text: string) => Promise<void>>(),
  runOnboardingFeatureSetup: vi.fn(),
  recordFeatureInteraction: vi.fn(),
  track: vi.fn()
}))

vi.mock('sonner', () => ({
  toast: {
    success: toastSuccess,
    error: toastError,
    warning: toastWarning,
    message: toastMessage
  }
}))

vi.mock('@/i18n/i18n', () => ({
  translate: (_key: string, fallback?: string) => fallback ?? _key
}))

vi.mock('@/i18n/use-translate', () => ({
  useTranslate: () => (key: string, fallback?: string) => fallback ?? key
}))

vi.mock('@/hooks/skills/runtime/use-onboarding-skill-runtime', () => ({
  useOnboardingSkillRuntime: () => ({
    agentRuntime: { runtime: 'wsl', wslDistro: null, label: 'WSL' },
    bundledSkillTarget: null,
    installDisabledReason: null,
    setupKey: 'wsl-test'
  })
}))

vi.mock('@/hooks/skills/installation/use-bundled-skill-install', () => ({
  useBundledSkillInstall: () => ({
    state: { kind: 'idle' },
    ready: true,
    install: vi.fn(),
    retry: vi.fn()
  }),
  bundledSkillInstallNeedsAttention: (state: { kind: string }) => state.kind === 'failed'
}))

vi.mock('@/hooks/skills/installation/use-bundled-skill-install-action', () => ({
  useBundledSkillInstallAction: () => ({ kind: 'run' })
}))

vi.mock('./agent-capability-setup-status', () => ({
  useAgentCapabilitySetupStatus: () => ({
    readiness: {
      browserUseSkillInstalled: false,
      browserUseSkillLoading: false,
      computerUseSkillInstalled: false,
      computerUseSkillLoading: false,
      computerUseReady: false,
      computerUseChecking: false,
      computerUseUnavailable: false,
      orchestrationSkillInstalled: false,
      orchestrationSkillLoading: false
    },
    installStatus: {
      browserUse: { label: '', tone: 'pending' },
      computerUse: { label: '', tone: 'pending' },
      orchestration: { label: '', tone: 'pending' },
      linearTickets: { label: '', tone: 'pending' }
    }
  }),
  getDefaultAgentCapabilitySetupSelection: () => ({
    browserUse: true,
    computerUse: false,
    orchestration: false,
    linearTickets: false
  }),
  isAgentCapabilityReadinessChecking: () => false,
  isAgentCapabilityReadinessComplete: () => false
}))

vi.mock('./agent-capability-setup-rows', () => ({
  AGENT_CAPABILITY_SETUP_ROWS: []
}))

vi.mock('./agent-capability-setup-copy', () => ({
  capabilitiesSetupBusyLabel: () => 'Setting up capabilities...',
  capabilityToggleLabel: () => 'Toggle capability'
}))

vi.mock('./AgentCapabilityStatusBadges', () => ({
  AgentCapabilityStatusNote: () => null,
  AgentCapabilityStatusPill: () => null
}))

vi.mock('../../../skills/setup/bundled-skill-setup-copy', () => ({
  bundledSkillSetupActionLabel: () => 'Install skills'
}))

vi.mock('../../../skills/setup/BundledSkillInstallStatus', () => ({
  BundledSkillInstallStatus: () => null
}))

vi.mock('../../../skills/setup/BundledSkillReplaceHint', () => ({
  BundledSkillReplaceHint: ({ children }: { children: React.ReactNode }) => <>{children}</>
}))

vi.mock('../../../onboarding/FeatureSetupInlineTerminal', () => ({
  FeatureSetupInlineTerminal: ({ command }: { command: string }) => (
    <div data-testid="inline-terminal">{command}</div>
  )
}))

vi.mock('../../../onboarding/onboarding-feature-setup', () => ({
  DEFAULT_ONBOARDING_FEATURE_SETUP_SELECTION: {
    browserUse: true,
    computerUse: true,
    orchestration: true,
    linearTickets: false
  },
  hasSelectedOnboardingFeatureSetup: (selection: Record<string, boolean>) =>
    Object.values(selection).some(Boolean),
  onboardingFeatureSetupRunTelemetry: () => null,
  onboardingFeatureSetupSkillNames: () => ['orca-cli'],
  runOnboardingFeatureSetup: (...args: unknown[]) => runOnboardingFeatureSetup(...args)
}))

vi.mock('@/lib/orca-team-policy', () => ({
  useOrcaTeamFeatureBlocked: () => false
}))

vi.mock('@/diagnostics/telemetry/telemetry', () => ({
  track
}))

vi.mock('@/store/actions', () => ({
  appStoreActions: { recordFeatureInteraction }
}))

vi.mock('@/lib/skills/installation/agent-feature-install-commands', () => ({
  buildAgentFeatureSkillInstallCommand: (skillNames: string[]) =>
    `npx skills add ${skillNames.join(' ')}`
}))

vi.mock('@/lib/skills/runtime/skill-runtime-command', () => ({
  buildSkillCommandForRuntime: (command: string, runtime?: { runtime: string }) =>
    runtime?.runtime === 'wsl' ? `env LC_ALL=C ${command}` : command
}))

import { AgentCapabilitiesSetupAction } from './AgentCapabilitiesSetupAction'

const COPIED_COMMAND = 'env LC_ALL=C npx skills add orca-cli'
const ipcWrapped = (message: string): Error =>
  new Error(`Error invoking remote method 'ui:writeClipboardText': Error: ${message}`)

const unhandledRejections: unknown[] = []
const onUnhandledRejection = (reason: unknown): void => {
  unhandledRejections.push(reason)
}

function renderSetupAction() {
  return render(
    <AgentCapabilitiesSetupAction
      onOrchestrationSkillInstalledChange={vi.fn()}
      onBrowserUseSkillInstalledChange={vi.fn()}
    />
  )
}

describe('AgentCapabilitiesSetupAction clipboard copy', () => {
  beforeEach(() => {
    writeClipboardText.mockReset().mockResolvedValue(undefined)
    runOnboardingFeatureSetup.mockReset().mockResolvedValue({
      selectedIds: ['browserUse'],
      skillNames: ['orca-cli'],
      computerUsePermissionsOpened: false,
      warnings: []
    })
    Object.defineProperty(window, 'api', {
      value: { ui: { writeClipboardText } },
      configurable: true
    })
    unhandledRejections.length = 0
    process.on('unhandledRejection', onUnhandledRejection)
  })

  afterEach(() => {
    process.off('unhandledRejection', onUnhandledRejection)
    cleanup()
    vi.clearAllMocks()
    expect(unhandledRejections).toEqual([])
  })

  it('toasts an oversized clipboard failure without leaving the rejection unhandled', async () => {
    writeClipboardText.mockRejectedValue(ipcWrapped(CLIPBOARD_TEXT_WRITE_TOO_LARGE_ERROR))
    renderSetupAction()

    fireEvent.click(screen.getByRole('button', { name: 'Install skills' }))

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith("Couldn't copy", {
        description: 'The text is too large to copy.'
      })
    )
    expect(writeClipboardText).toHaveBeenCalledWith(COPIED_COMMAND)
    expect(screen.queryByTestId('inline-terminal')).toBeNull()
  })

  it('toasts a generic clipboard failure and keeps the setup command off screen', async () => {
    writeClipboardText.mockRejectedValue(ipcWrapped('xclip exited with 1'))
    renderSetupAction()

    fireEvent.click(screen.getByRole('button', { name: 'Install skills' }))

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith("Couldn't copy", { description: undefined })
    )
    expect(screen.queryByTestId('inline-terminal')).toBeNull()
  })

  it('opens the inline terminal when the command copies successfully', async () => {
    renderSetupAction()

    fireEvent.click(screen.getByRole('button', { name: 'Install skills' }))

    await waitFor(() =>
      expect(screen.getByTestId('inline-terminal').textContent).toBe('npx skills add orca-cli')
    )
    expect(writeClipboardText).toHaveBeenCalledWith(COPIED_COMMAND)
    expect(toastError).not.toHaveBeenCalled()
  })
})

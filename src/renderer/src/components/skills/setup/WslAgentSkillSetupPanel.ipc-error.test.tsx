// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { WslAgentSkillSetupPanel } from './WslAgentSkillSetupPanel'

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))
vi.mock('@/i18n/use-translate', () => ({
  useTranslate: () => (_key: string, fallback: string) => fallback
}))
vi.mock('./SkillSetupRow', () => ({
  SkillSetupRow: ({ actions }: { actions: ReactNode }) => <div>{actions}</div>
}))
vi.mock('./SkillSetupCommand', () => ({
  SkillSetupCommand: ({ onCopy }: { onCopy: () => void }) => (
    <button type="button" onClick={onCopy}>
      Copy command
    </button>
  )
}))
vi.mock('../../onboarding/OnboardingInlineCommandTerminal', () => ({
  OnboardingInlineCommandTerminal: () => null
}))

const initialApi = window.api

afterEach(() => {
  cleanup()
  Object.assign(window, { api: initialApi })
  vi.clearAllMocks()
})

it('shows the clipboard failure without the Electron IPC wrapper', async () => {
  const writeClipboardText = vi
    .fn()
    .mockRejectedValue(
      new Error("Error invoking remote method 'clipboard:writeText': Error: clipboard unavailable")
    )
  Object.assign(window, { api: { ui: { writeClipboardText } } })

  render(
    <WslAgentSkillSetupPanel
      title="Agent skill"
      description={null}
      command="orca skills install"
      terminalTitle="Setup"
      terminalAriaLabel="Setup terminal"
      terminalWorktreeId="worktree-1"
      installed={false}
      loading={false}
      error={null}
      onRecheck={() => undefined}
    />
  )

  fireEvent.click(screen.getByRole('button', { name: 'Install' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Copy command' }))

  await waitFor(() => expect(toast.error).toHaveBeenCalledWith('clipboard unavailable'))
})

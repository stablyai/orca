// @vitest-environment happy-dom
import type { InputHTMLAttributes, ReactNode } from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { TerminalShellCommandWrapperSection } from './TerminalShellCommandWrapperSection'

vi.mock('@/i18n/i18n', () => ({
  i18n: { language: 'en' },
  translate: (_key: string, fallback: string) => fallback
}))

vi.mock('@/components/settings/section-layout/SearchableSetting', () => ({
  SearchableSetting: ({ children }: { children: ReactNode }) => <>{children}</>
}))

vi.mock('../form-controls/SettingsFormControls', () => ({
  SettingsRow: ({ label, control }: { label: ReactNode; control: ReactNode }) => (
    <label>
      {label}
      {control}
    </label>
  ),
  SettingsSubsectionHeader: ({
    title,
    description
  }: {
    title: ReactNode
    description: ReactNode
  }) => (
    <header>
      <h2>{title}</h2>
      <p>{description}</p>
    </header>
  )
}))

vi.mock('../../ui/input', () => ({
  Input: (props: InputHTMLAttributes<HTMLInputElement>) => <input {...props} />
}))

it('does not save a wrapper draft canceled with Escape', () => {
  const updateSettings = vi.fn()
  const settings = { shellCommandWrapper: 'devenv shell -- $CMD' } as GlobalSettings
  render(<TerminalShellCommandWrapperSection settings={settings} updateSettings={updateSettings} />)

  const input = screen.getByRole('textbox', { name: 'Command Wrapper' }) as HTMLInputElement
  input.focus()
  fireEvent.change(input, { target: { value: 'nix-shell -- $CMD' } })
  fireEvent.keyDown(input, { key: 'Escape' })

  expect(input.value).toBe('devenv shell -- $CMD')
  expect(updateSettings).not.toHaveBeenCalled()
})

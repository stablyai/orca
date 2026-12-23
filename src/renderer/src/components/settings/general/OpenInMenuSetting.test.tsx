// @vitest-environment happy-dom

import type React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { OpenInApplication } from '../../../../../shared/ui-chrome/ui-chrome-types'
import { getOpenInAppPreset } from '@/lib/files/os-open/open-in-app-catalog'
import { BUILT_IN_EDITOR_COMMANDS } from '../../../../../shared/editor/launch/open-in-applications'
import { createPresetOpenInApplication, OpenInMenuSetting } from './OpenInMenuSetting'

// The menu renders inline so "Custom app" goes through the editor's real add path.
vi.mock('../../ui/dropdown-menu', () => ({
  DropdownMenu: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DropdownMenuTrigger: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  DropdownMenuContent: ({ children }: { children: React.ReactNode }) => (
    <div role="menu">{children}</div>
  ),
  DropdownMenuItem: ({
    children,
    disabled,
    onSelect
  }: {
    children: React.ReactNode
    disabled?: boolean
    onSelect?: () => void
  }) => (
    <button type="button" disabled={disabled} onClick={() => onSelect?.()}>
      {children}
    </button>
  ),
  DropdownMenuShortcut: ({ children }: { children: React.ReactNode }) => <span>{children}</span>
}))

function presetApplication(command: string): OpenInApplication {
  const preset = getOpenInAppPreset({ command })
  if (!preset) {
    throw new Error(`missing Open in preset for ${command}`)
  }
  return createPresetOpenInApplication(preset)
}

const vscode = presetApplication(BUILT_IN_EDITOR_COMMANDS.vscode)
const zed = presetApplication(BUILT_IN_EDITOR_COMMANDS.zed)

function rowLabels(): (string | null)[] {
  return screen
    .getAllByText(/^(VS Code|Zed|New app)$/)
    .filter((element) => !element.closest('[role="menu"]'))
    .map((element) => element.textContent)
}

describe('OpenInMenuSetting incomplete rows', () => {
  afterEach(() => {
    cleanup()
  })

  it('saves a removal while a custom row is empty and keeps that row after the reload', () => {
    const updateSettings = vi.fn()
    const { rerender } = render(
      <OpenInMenuSetting applications={[vscode, zed]} updateSettings={updateSettings} />
    )
    fireEvent.click(screen.getByText('Custom app'))
    expect(rowLabels()).toEqual(['VS Code', 'Zed', 'New app'])

    fireEvent.click(screen.getAllByRole('button', { name: 'Remove app' })[1])

    expect(updateSettings).toHaveBeenCalledWith({ openInApplications: [vscode] })
    rerender(<OpenInMenuSetting applications={[vscode]} updateSettings={updateSettings} />)
    expect(rowLabels()).toEqual(['VS Code', 'New app'])
  })

  it('commits the saved version of a row whose command was cleared', () => {
    const updateSettings = vi.fn()
    const { rerender } = render(
      <OpenInMenuSetting applications={[vscode, zed]} updateSettings={updateSettings} />
    )
    fireEvent.click(screen.getAllByRole('button', { name: 'Edit app' })[1])
    const command = screen.getByDisplayValue(BUILT_IN_EDITOR_COMMANDS.zed)

    fireEvent.change(command, { target: { value: '' } })
    fireEvent.blur(command)
    expect(updateSettings).toHaveBeenLastCalledWith({ openInApplications: [vscode, zed] })

    fireEvent.click(screen.getAllByRole('button', { name: 'Remove app' })[0])
    expect(updateSettings).toHaveBeenLastCalledWith({ openInApplications: [zed] })
    rerender(<OpenInMenuSetting applications={[zed]} updateSettings={updateSettings} />)
    expect(rowLabels()).toEqual(['Zed'])
    expect(screen.queryByDisplayValue(BUILT_IN_EDITOR_COMMANDS.zed)).toBeNull()
  })

  it('gives a preset its own id while a cleared row still holds the preset id', () => {
    const updateSettings = vi.fn()
    render(<OpenInMenuSetting applications={[zed]} updateSettings={updateSettings} />)
    fireEvent.click(screen.getByRole('button', { name: 'Edit app' }))
    fireEvent.change(screen.getByDisplayValue(BUILT_IN_EDITOR_COMMANDS.zed), {
      target: { value: '' }
    })

    const presetItem = screen
      .getAllByRole('button', { name: 'Zed' })
      .find((element) => element.closest('[role="menu"]'))
    fireEvent.click(presetItem!)

    const { openInApplications } = updateSettings.mock.lastCall![0]
    expect(openInApplications).toHaveLength(2)
    expect(openInApplications[0]).toEqual(zed)
    expect(openInApplications[1]).toMatchObject({ label: zed.label, command: zed.command })
    expect(openInApplications[1].id).not.toBe(zed.id)
  })
})

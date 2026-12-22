// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import type { AgentSessionRewindConfirmAnswer } from '../../../../../../shared/agent-session/lifecycle/rewind/agent-session-rewind-request'
import {
  createNativeChatRewindDialogController,
  NativeChatRewindDialogHost
} from './NativeChatRewindDialog'

const updateSettings = vi.fn(async (updates: Partial<GlobalSettings>) => {
  const settings = useAppStore.getState().settings
  useAppStore.setState({ settings: settings && { ...settings, ...updates } })
})

function setRemembered(value: boolean | undefined): void {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the dialog reads only this setting.
  const settings = { nativeChatRewindRestoresFiles: value } as GlobalSettings
  useAppStore.setState({ settings, updateSettings })
}

async function openDialog(canRestoreFiles = true): Promise<{
  answer: Promise<AgentSessionRewindConfirmAnswer>
}> {
  const controller = createNativeChatRewindDialogController()
  render(<NativeChatRewindDialogHost controller={controller} />)
  let answer!: Promise<AgentSessionRewindConfirmAnswer>
  act(() => {
    answer = controller.open('user-1', async () =>
      canRestoreFiles
        ? { canRestoreFiles: true }
        : { canRestoreFiles: false, reason: 'checkpoint-unavailable' }
    )
  })
  await waitFor(() => expect(screen.getByRole('checkbox')).toBeTruthy())
  if (canRestoreFiles) {
    await waitFor(() =>
      expect(screen.getByRole('checkbox').hasAttribute('data-disabled')).toBe(false)
    )
  }
  return { answer }
}

function filesChecked(): boolean {
  return screen.getByRole('checkbox').getAttribute('aria-checked') === 'true'
}

beforeEach(() => updateSettings.mockClear())
afterEach(cleanup)

describe('rewind dialog file choice', () => {
  it('starts with files checked when nothing is remembered', async () => {
    setRemembered(undefined)
    await openDialog()
    expect(filesChecked()).toBe(true)
  })

  it('starts from the last confirmed choice', async () => {
    setRemembered(false)
    await openDialog()
    expect(filesChecked()).toBe(false)
    expect(screen.getByRole('button', { name: 'Rewind' })).toBeTruthy()
  })

  it('remembers an unchecked box once the rewind is confirmed', async () => {
    setRemembered(true)
    const { answer } = await openDialog()
    fireEvent.click(screen.getByRole('checkbox'))
    fireEvent.click(screen.getByRole('button', { name: 'Rewind' }))

    await expect(answer).resolves.toEqual({ confirmed: true, restoreFiles: false })
    expect(updateSettings).toHaveBeenCalledWith({ nativeChatRewindRestoresFiles: false })
  })

  it('does not remember a choice from a canceled dialog', async () => {
    setRemembered(true)
    const { answer } = await openDialog()
    fireEvent.click(screen.getByRole('checkbox'))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    await expect(answer).resolves.toEqual({ confirmed: false })
    expect(updateSettings).not.toHaveBeenCalled()
  })

  it('keeps the remembered choice when no file snapshot is available', async () => {
    setRemembered(true)
    const { answer } = await openDialog(false)
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Rewind' }).hasAttribute('disabled')).toBe(false)
    )
    fireEvent.click(screen.getByRole('button', { name: 'Rewind' }))

    await expect(answer).resolves.toEqual({ confirmed: true, restoreFiles: false })
    expect(updateSettings).not.toHaveBeenCalled()
  })
})

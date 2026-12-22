// @vitest-environment happy-dom
import { act } from 'react'
import { cleanup, renderHook, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { useAppStore } from '@/store'
import { useConfirmPhoneRemoval } from './phone-removal'

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))
vi.mock('sonner', () => ({ toast }))

const phone = { deviceId: 'qr', name: 'Work Pixel', pairedAt: 1, lastSeenAt: 1 }
const phones = [
  phone,
  { ...phone, deviceId: 'account', name: 'Alex’s iPhone', signedIn: true as const }
]
const save = vi.fn(async (updates: object) => {
  useAppStore.setState((state) => ({ settings: { ...state.settings!, ...updates } }))
})

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  useAppStore.setState({
    settings: { ...useAppStore.getState().settings!, skipRemovePhoneConfirm: false },
    updateSettingsOrThrow: save
  })
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

it('stops asking once ticked and confirmed, but always asks for a signed-in phone', async () => {
  const user = userEvent.setup()
  const { result } = renderHook(() => useConfirmPhoneRemoval(), {
    wrapper: ConfirmationDialogProvider
  })
  const ask = (deviceId: string): Promise<boolean> => {
    let answer!: Promise<boolean>
    act(() => {
      answer = result.current(phones, deviceId)
    })
    return answer
  }

  const canceled = ask('qr')
  await user.click(await screen.findByRole('checkbox'))
  await user.click(screen.getByRole('button', { name: 'Cancel' }))
  await expect(canceled).resolves.toBe(false)
  expect(save).not.toHaveBeenCalled()

  save.mockRejectedValueOnce(new Error('disk full'))
  const unsaved = ask('qr')
  await user.click(await screen.findByRole('checkbox'))
  await user.click(screen.getByRole('button', { name: 'Remove' }))
  await expect(unsaved).resolves.toBe(true)
  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith('Could not save the confirmation preference.')
  )

  const confirmed = ask('qr')
  await user.click(await screen.findByRole('checkbox'))
  await user.click(screen.getByRole('button', { name: 'Remove' }))
  await expect(confirmed).resolves.toBe(true)
  await waitFor(() => expect(useAppStore.getState().settings?.skipRemovePhoneConfirm).toBe(true))

  await expect(ask('qr')).resolves.toBe(true)
  expect(toast.success).not.toHaveBeenCalled()

  const signedIn = ask('account')
  await screen.findByText('Remove Alex’s iPhone?')
  expect(screen.queryByRole('checkbox')).toBeNull()
  await user.click(screen.getByRole('button', { name: 'Remove' }))
  await expect(signedIn).resolves.toBe(true)
})

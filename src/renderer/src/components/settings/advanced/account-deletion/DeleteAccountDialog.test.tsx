// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DeleteAccountDialog } from './DeleteAccountDialog'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: Error) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const accountDeletionPreview = vi.fn()
const accountDeletionStart = vi.fn()
const signOutCurrentOrcaProfile = vi.fn()

vi.mock('@/store/use-app-store-keys', () => ({
  useAppStoreKey: () => ({ cloud: { email: 'alice@example.com' } })
}))

vi.mock('@/store/app-store-actions', () => ({
  appStoreActions: {
    signOutCurrentOrcaProfile: (...args: unknown[]) => signOutCurrentOrcaProfile(...args)
  }
}))

beforeEach(() => {
  accountDeletionPreview.mockReset()
  accountDeletionStart.mockReset()
  signOutCurrentOrcaProfile.mockReset()
  accountDeletionPreview.mockResolvedValue({
    status: 'ok',
    preview: {
      blocked: false,
      email: 'alice@example.com',
      teams: []
    }
  })
  signOutCurrentOrcaProfile.mockResolvedValue({ auth: { state: 'disconnected' } })
  Object.assign(window, {
    api: {
      orcaProfiles: {
        accountDeletionPreview,
        accountDeletionStart
      }
    }
  })
})

afterEach(cleanup)

describe('DeleteAccountDialog double-submit guard', () => {
  it('calls accountDeletionStart only once on synchronous double click', async () => {
    const pending = deferred<{ status: 'deleting' }>()
    accountDeletionStart.mockReturnValue(pending.promise)
    const onClose = vi.fn()

    render(<DeleteAccountDialog open onOpenChange={onClose} />)

    const emailInput = await waitFor(() => screen.getByRole('textbox'))
    fireEvent.change(emailInput, { target: { value: 'alice@example.com' } })
    const deleteButton = screen.getByRole('button', { name: 'Delete account' })

    act(() => {
      fireEvent.click(deleteButton)
      fireEvent.click(deleteButton)
    })

    expect(accountDeletionStart).toHaveBeenCalledTimes(1)

    await act(async () => {
      pending.resolve({ status: 'deleting' })
      await pending.promise
    })
  })
})

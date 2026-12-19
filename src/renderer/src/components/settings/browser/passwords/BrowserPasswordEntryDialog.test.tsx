// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserPasswordEntryEditResult } from '../../../../../../shared/browser/passwords/browser-passwords-types'
import { BrowserPasswordEntryDialog } from './BrowserPasswordEntryDialog'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: Error) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const addEntry = vi.fn()
const updateEntry = vi.fn()

beforeEach(() => {
  addEntry.mockReset()
  updateEntry.mockReset()
  Object.assign(window, {
    api: {
      browserPasswords: {
        addEntry,
        updateEntry
      }
    }
  })
})

afterEach(cleanup)

describe('BrowserPasswordEntryDialog save guard', () => {
  it('calls addEntry only once on synchronous double submit', async () => {
    const pending = deferred<BrowserPasswordEntryEditResult>()
    addEntry.mockReturnValue(pending.promise)
    const onDone = vi.fn()

    render(
      <BrowserPasswordEntryDialog
        browserProfileId="default"
        start={{ mode: 'add' }}
        onDone={onDone}
      />
    )

    fireEvent.change(screen.getByLabelText('Site'), { target: { value: 'example.com' } })
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'secret' } })
    const form = screen.getByLabelText('Site').closest('form')!

    act(() => {
      fireEvent.submit(form)
      fireEvent.submit(form)
    })

    expect(addEntry).toHaveBeenCalledTimes(1)

    await act(async () => {
      pending.resolve({ ok: true })
      await pending.promise
    })
    expect(onDone).toHaveBeenCalledWith(true)
  })

  it('clears saving state and shows error when addEntry rejects so user can retry', async () => {
    addEntry.mockRejectedValueOnce(new Error('ipc down'))
    const onDone = vi.fn()

    render(
      <BrowserPasswordEntryDialog
        browserProfileId="default"
        start={{ mode: 'add' }}
        onDone={onDone}
      />
    )

    fireEvent.change(screen.getByLabelText('Site'), { target: { value: 'example.com' } })
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'secret' } })
    const saveButton = screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement

    await act(async () => {
      fireEvent.submit(screen.getByLabelText('Site').closest('form')!)
    })

    await waitFor(() => {
      expect(screen.getByText('Could not save this password.')).not.toBeNull()
    })
    expect(saveButton.disabled).toBe(false)
    expect(onDone).not.toHaveBeenCalled()
  })
})

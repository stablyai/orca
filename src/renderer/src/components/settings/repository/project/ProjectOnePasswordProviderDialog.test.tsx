// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ProjectOnePasswordProviderDialog } from './ProjectOnePasswordProviderDialog'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

afterEach(cleanup)

describe('ProjectOnePasswordProviderDialog re-entry guard', () => {
  it('calls onSave only once on synchronous double submit and blocks concurrent disconnect', async () => {
    const pendingSave = deferred<void>()
    const onSave = vi.fn(() => pendingSave.promise)
    const onDisconnect = vi.fn(async () => {})

    render(
      <ProjectOnePasswordProviderDialog
        open
        initialConfig={{ enabled: true, vault: 'Engineering' }}
        onOpenChange={vi.fn()}
        onSave={onSave}
        onDisconnect={onDisconnect}
      />
    )

    const form = screen.getByLabelText('Default vault (optional)').closest('form')!
    const disconnectButton = screen.getByRole('button', { name: 'Disconnect' })

    act(() => {
      fireEvent.submit(form)
      fireEvent.submit(form)
      fireEvent.click(disconnectButton)
    })

    expect(onSave).toHaveBeenCalledTimes(1)
    expect(onDisconnect).not.toHaveBeenCalled()

    await act(async () => {
      pendingSave.resolve()
      await pendingSave.promise
    })
  })
})

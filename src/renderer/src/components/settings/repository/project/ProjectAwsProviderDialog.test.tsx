// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ProjectAwsProviderDialog } from './ProjectAwsProviderDialog'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

afterEach(cleanup)

describe('ProjectAwsProviderDialog re-entry guard', () => {
  it('calls onSave only once on synchronous double submit and blocks concurrent disconnect', async () => {
    const pendingSave = deferred<void>()
    const onSave = vi.fn(() => pendingSave.promise)
    const onDisconnect = vi.fn(async () => {})

    render(
      <ProjectAwsProviderDialog
        open
        initialConfig={{ enabled: true, region: 'us-east-1' }}
        onOpenChange={vi.fn()}
        onSave={onSave}
        onDisconnect={onDisconnect}
      />
    )

    const form = screen.getByLabelText('Region').closest('form')!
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

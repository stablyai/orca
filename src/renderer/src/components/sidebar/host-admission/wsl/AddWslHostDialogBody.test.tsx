// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { AddWslHostDialogBody } from './AddWslHostDialogBody'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('asks main to set files aside only for an Add the user confirmed', async () => {
  const add = vi.fn(async () => ({
    ok: false,
    kind: 'failed',
    message: 'unclear',
    leftoverServerFiles: true
  }))
  const listDistros = async () => [
    { name: 'Ubuntu', state: 'running', version: 2, environmentId: null }
  ]
  vi.stubGlobal('api', { runtimeEnvironments: { wslHosts: { add, listDistros } } })
  render(
    <Dialog open>
      <DialogContent>
        <AddWslHostDialogBody
          adding={false}
          onAddingChange={() => {}}
          onAdded={() => {}}
          onCancel={() => {}}
        />
      </DialogContent>
    </Dialog>
  )
  const addButton = await screen.findByRole('button', { name: 'Add host' })
  await vi.waitFor(() => expect(addButton).toHaveProperty('disabled', false))
  fireEvent.click(addButton)
  fireEvent.click(await screen.findByRole('button', { name: /^Set aside old server files/ }))
  expect(add.mock.calls).toEqual([[{ distro: 'Ubuntu', startIfStopped: false }]])
  fireEvent.click(await screen.findByRole('button', { name: 'Set aside and connect' }))
  await vi.waitFor(() => expect(add).toHaveBeenCalledTimes(2))
  expect(add).toHaveBeenLastCalledWith({
    distro: 'Ubuntu',
    startIfStopped: false,
    setAsideLeftovers: true
  })
})

// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import type { WslHostDistro } from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import { AddWslHostDialogBody } from './AddWslHostDialogBody'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('closes the set-aside question when a list refresh takes its distro away', async () => {
  let distros = [distro('Ubuntu'), distro('Debian')]
  const add = vi.fn(async () => ({
    ok: false,
    kind: 'failed',
    message: 'leftover files',
    leftoverServerFiles: true
  }))
  vi.stubGlobal('api', {
    ...window.api,
    runtimeEnvironments: { wslHosts: { listDistros: async () => distros, add } }
  })
  render(
    <Dialog open>
      <DialogContent>
        <AddWslHostDialogBody
          initialDistro="Ubuntu"
          adding={false}
          onAddingChange={() => {}}
          onAdded={() => {}}
          onCancel={() => {}}
        />
      </DialogContent>
    </Dialog>
  )
  // The button is there but disabled until the distro list arrives; a click before that does nothing.
  const addHost = await screen.findByRole<HTMLButtonElement>('button', { name: 'Add host' })
  await waitFor(() => expect(addHost.disabled).toBe(false))
  fireEvent.click(addHost)
  fireEvent.click(await screen.findByRole('button', { name: /Set aside old server files/ }))
  await screen.findByRole('button', { name: 'Set aside and connect' })

  distros = [distro('Debian')]
  await act(async () => {
    window.dispatchEvent(new Event('focus'))
  })

  await waitFor(() =>
    expect(screen.queryByRole('button', { name: 'Set aside and connect' })).toBeNull()
  )
  expect(add).toHaveBeenCalledTimes(1)
})

function distro(name: string): WslHostDistro {
  return { name, version: 2, state: 'running', environmentId: null }
}

// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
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
  // act() settles each step, so no wait has a time limit a busy machine can miss.
  await act(async () => {})
  await press('Add host')
  await press('Set aside old server files in Ubuntu…')
  expect(screen.queryByRole('button', { name: 'Set aside and connect' })).not.toBeNull()

  distros = [distro('Debian')]
  await act(async () => {
    window.dispatchEvent(new Event('focus'))
  })

  expect(screen.queryByRole('button', { name: 'Set aside and connect' })).toBeNull()
  expect(add).toHaveBeenCalledTimes(1)
})

async function press(name: string): Promise<void> {
  const button = screen.getByRole<HTMLButtonElement>('button', { name })
  expect(button.disabled).toBe(false)
  await act(async () => void fireEvent.click(button))
}

function distro(name: string): WslHostDistro {
  return { name, version: 2, state: 'running', environmentId: null }
}

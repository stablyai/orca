// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { AddWslHostFormPanel } from './AddWslHostFormPanel'

beforeAll(() => {
  Element.prototype.scrollIntoView ??= () => {}
})

afterEach(() => {
  cleanup()
})

function renderPanel(callbacks: { onSelectDistro?: () => void; onSubmit?: () => void } = {}) {
  render(
    <Dialog open>
      <DialogContent>
        <AddWslHostFormPanel
          distros={[
            { name: 'Debian', state: 'running', version: 2, environmentId: null },
            { name: 'Ubuntu', state: 'running', version: 2, environmentId: 'env-ubuntu' },
            { name: 'Legacy', state: 'stopped', version: 1, environmentId: null }
          ]}
          loading={false}
          refreshing={false}
          selectedDistro="Debian"
          error={null}
          adding={false}
          serverFilesMissing={false}
          onSelectDistro={callbacks.onSelectDistro ?? (() => {})}
          onRefresh={() => {}}
          onSubmit={callbacks.onSubmit ?? (() => {})}
          onCancel={() => {}}
        />
      </DialogContent>
    </Dialog>
  )
}

// The open list covers the footer, so a list left open turns the next Add click into another pick.
it('closes the distro list when an unaddable row is clicked, keeping the selection', () => {
  const onSelectDistro = vi.fn()
  renderPanel({ onSelectDistro })

  for (const unaddable of [/Ubuntu/, /Legacy/]) {
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter' })
    fireEvent.click(screen.getByRole('option', { name: unaddable }))
    expect(screen.queryByRole('listbox')).toBeNull()
  }
  expect(onSelectDistro).not.toHaveBeenCalled()
})

// A double-click on an unaddable row must not land its second click on the footer underneath.
it('ignores a footer click at the row spot until the pointer moves', () => {
  const onSubmit = vi.fn()
  renderPanel({ onSubmit })
  fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter' })
  fireEvent.click(screen.getByRole('option', { name: /Legacy/ }), { clientX: 100, clientY: 200 })

  const add = screen.getByRole('button', { name: 'Add host' })
  fireEvent.click(add, { clientX: 100, clientY: 200, detail: 2 })
  expect(onSubmit).not.toHaveBeenCalled()

  fireEvent.click(add, { detail: 0 })
  expect(onSubmit).toHaveBeenCalledTimes(1)

  fireEvent.pointerMove(window, { clientX: 140, clientY: 240 })
  fireEvent.click(add, { clientX: 100, clientY: 200, detail: 1 })
  expect(onSubmit).toHaveBeenCalledTimes(2)
})

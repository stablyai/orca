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

  fireEvent.pointerMove(window, { clientX: 140, clientY: 240 })
  fireEvent.click(add, { clientX: 100, clientY: 200, detail: 1 })
  expect(onSubmit).toHaveBeenCalled()
})

it('lets keyboard activation and a tap elsewhere through the footer guard', () => {
  const onSubmit = vi.fn()
  renderPanel({ onSubmit })
  const add = screen.getByRole('button', { name: 'Add host' })
  const armAt = { clientX: 100, clientY: 200 }

  fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter' })
  fireEvent.click(screen.getByRole('option', { name: /Legacy/ }), armAt)
  fireEvent.click(add, { ...armAt, detail: 0 })
  expect(onSubmit).toHaveBeenCalled()

  onSubmit.mockClear()
  fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter' })
  fireEvent.click(screen.getByRole('option', { name: /Legacy/ }), armAt)
  fireEvent.click(add, { ...armAt, detail: 1 })
  expect(onSubmit).not.toHaveBeenCalled()
  // A touch tap elsewhere sends pointerdown with no pointermove.
  fireEvent.pointerDown(window, { clientX: 300, clientY: 50 })
  fireEvent.click(add, { ...armAt, detail: 1 })
  expect(onSubmit).toHaveBeenCalled()
})

// A touch or pen double-tap drifts past the spot, and its press releases the guard before the click.
it('ignores the drifted second tap of a double-tap on an unaddable row', () => {
  const onSubmit = vi.fn()
  renderPanel({ onSubmit })
  fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter' })
  fireEvent.click(screen.getByRole('option', { name: /Legacy/ }), { clientX: 100, clientY: 200 })

  fireEvent.pointerDown(window, { clientX: 100, clientY: 210 })
  fireEvent.click(screen.getByRole('button', { name: 'Add host' }), {
    clientX: 100,
    clientY: 210,
    detail: 2
  })
  expect(onSubmit).not.toHaveBeenCalled()
})

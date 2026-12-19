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

// The open list covers the footer, so a list left open turns the next Add click into another pick.
it('closes the distro list when an unaddable row is clicked, keeping the selection', () => {
  const onSelectDistro = vi.fn()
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
          onSelectDistro={onSelectDistro}
          onRefresh={() => {}}
          onSubmit={() => {}}
          onCancel={() => {}}
        />
      </DialogContent>
    </Dialog>
  )

  for (const unaddable of [/Ubuntu/, /Legacy/]) {
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter' })
    fireEvent.click(screen.getByRole('option', { name: unaddable }))
    expect(screen.queryByRole('listbox')).toBeNull()
  }
  expect(onSelectDistro).not.toHaveBeenCalled()
})

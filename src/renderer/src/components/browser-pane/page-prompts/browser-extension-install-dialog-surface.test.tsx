// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { BrowserExtensionInstallDialogSurface } from './browser-extension-install-dialog-surface'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

it('focuses Add without scrolling the access summary out of view', () => {
  const focus = vi.spyOn(HTMLElement.prototype, 'focus')
  render(
    <BrowserExtensionInstallDialogSurface
      activeRequest={{
        requestId: 'r1',
        kind: 'install',
        name: 'Example',
        iconDataUrl: null,
        permissions: [],
        hostPermissions: ['https://*.example.com/*'],
        profileLabel: null
      }}
      respondingRequestId={null}
      respond={() => {}}
    />
  )

  const add = screen.getByRole('button', { name: 'Add' })
  expect(document.activeElement).toBe(add)
  const addFocusCalls = focus.mock.contexts.flatMap((context, index) =>
    context === add ? [focus.mock.calls[index]] : []
  )
  expect(addFocusCalls).toEqual([[{ preventScroll: true }]])
})

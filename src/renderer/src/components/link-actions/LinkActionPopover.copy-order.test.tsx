// @vitest-environment happy-dom

import { act, fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { copyClipboardText } from '@/lib/clipboard/copy-clipboard-text'
import { LinkActionPopover } from './LinkActionPopover'

it('does not replace a newer copy when the host names an earlier link late', async () => {
  let clipboard = ''
  vi.stubGlobal('api', {
    ui: {
      writeClipboardText: async (text: string) => {
        clipboard = text
      }
    }
  })
  const hostPath = Promise.withResolvers<string>()
  render(
    <TooltipProvider>
      <LinkActionPopover
        request={{
          anchorX: 0,
          anchorY: 0,
          destination: 'README.md',
          copyValue: '/repo/README.md',
          pendingCopyValue: hostPath.promise,
          kind: 'file',
          primary: { label: 'Open file', run: () => {} },
          restoreFocus: () => {}
        }}
        onClose={() => {}}
      />
    </TooltipProvider>
  )

  fireEvent.click(screen.getByRole('button', { name: 'Copy file path' }))
  await copyClipboardText({ text: 'newer text', failureMessage: '' })
  await act(async () => hostPath.resolve('/repo/pkg/README.md'))
  expect(clipboard).toBe('newer text')

  fireEvent.click(screen.getByRole('button', { name: 'Copy file path' }))
  await act(async () => {})
  expect(clipboard).toBe('/repo/pkg/README.md')
})

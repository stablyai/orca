// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '../../ui/tooltip'
import {
  AgentSessionSourceHomeInput,
  buildCodexSessionSourceHomeControl
} from './codex-session-source-home-control'

afterEach(cleanup)

it('keeps a pending folder save when Escape is pressed', async () => {
  let finishSave = (): void => {}
  const updateSettings = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        finishSave = resolve
      })
  )
  render(
    <TooltipProvider>
      <AgentSessionSourceHomeInput
        {...buildCodexSessionSourceHomeControl({ codexSessionSourceHome: {} }, updateSettings)}
      />
    </TooltipProvider>
  )
  const input = screen.getByRole<HTMLInputElement>('textbox')
  input.focus()
  fireEvent.change(input, { target: { value: '/work/codex' } })
  fireEvent.keyDown(input, { key: 'Enter' })

  act(() => input.focus())
  fireEvent.keyDown(input, { key: 'Escape' })
  await act(async () => finishSave())

  expect(input.value).toBe('/work/codex')
  expect(updateSettings.mock.calls).toEqual([[{ codexSessionSourceHome: { host: '/work/codex' } }]])
})

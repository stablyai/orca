// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentCommandOverrideInput } from './AgentLaunchDefaultsEditor'

afterEach(cleanup)

it('keeps a pending command save when Escape is pressed', async () => {
  let finishSave = (): void => {}
  const onSaveOverride = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        finishSave = resolve
      })
  )
  render(
    <AgentCommandOverrideInput
      defaultCmd="codex"
      cmdOverride={undefined}
      onSaveOverride={onSaveOverride}
    />
  )
  const input = screen.getByRole<HTMLInputElement>('textbox')
  input.focus()
  fireEvent.change(input, { target: { value: 'codex-beta' } })
  fireEvent.keyDown(input, { key: 'Enter' })

  act(() => input.focus())
  fireEvent.keyDown(input, { key: 'Escape' })
  await act(async () => finishSave())

  expect(input.value).toBe('codex-beta')
  expect(onSaveOverride.mock.calls).toEqual([['codex-beta']])
})

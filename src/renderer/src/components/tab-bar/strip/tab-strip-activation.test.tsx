// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useTabStripActivation } from './tab-strip-activation'

afterEach(cleanup)

function Tab({ onActivate, disabled }: { onActivate: () => void; disabled?: boolean }) {
  const { onKeyDown } = useTabStripActivation({ onActivate, disabled })
  return <div role="button" tabIndex={0} data-testid="tab" onKeyDown={onKeyDown} />
}

it.each(['Enter', ' '])('activates when %j is pressed on the tab root', (key) => {
  const onActivate = vi.fn()
  render(<Tab onActivate={onActivate} />)

  const notCanceled = fireEvent.keyDown(screen.getByTestId('tab'), { key })

  expect(onActivate).toHaveBeenCalledTimes(1)
  expect(notCanceled).toBe(false)
})

it('ignores keys while disabled', () => {
  const onActivate = vi.fn()
  render(<Tab onActivate={onActivate} disabled />)

  fireEvent.keyDown(screen.getByTestId('tab'), { key: 'Enter' })
  fireEvent.keyDown(screen.getByTestId('tab'), { key: ' ' })

  expect(onActivate).not.toHaveBeenCalled()
})

// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { SettingsSegmentedControl } from './SettingsSegmentedControl'

afterEach(cleanup)

const options = ['ask', 'auto', 'off'].map((value) => ({ value, label: value }))

it('waits for Space or Enter in explicit mode, where selecting can push to a fork', async () => {
  const user = userEvent.setup()
  const onChange = vi.fn()
  render(
    <SettingsSegmentedControl
      value="ask"
      onChange={onChange}
      options={options}
      activation="explicit"
    />
  )
  await user.tab()
  await user.keyboard('{ArrowRight}')
  expect(document.activeElement).toBe(screen.getByRole('radio', { name: 'auto' }))
  expect(onChange).not.toHaveBeenCalled()
  await user.keyboard(' ')
  await user.keyboard('{ArrowRight}{Enter}')
  expect(onChange.mock.calls).toEqual([['auto'], ['off']])
})

it('selects on arrow by default', async () => {
  const user = userEvent.setup()
  const onChange = vi.fn()
  render(<SettingsSegmentedControl value="ask" onChange={onChange} options={options} />)
  await user.tab()
  await user.keyboard('{ArrowRight}')
  expect(onChange.mock.calls).toEqual([['auto']])
})

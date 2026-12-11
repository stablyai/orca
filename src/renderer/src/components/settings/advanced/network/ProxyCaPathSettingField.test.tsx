// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { PROXY_CA_PATH_FAILURE_COPY } from '../../../../../../shared/network/network-proxy'
import { ProxyCaPathSettingField } from './ProxyCaPathSettingField'

afterEach(cleanup)

it('commits emptying the field while the previous save has not reached the store', () => {
  const onCommit = vi.fn()
  // The value prop never changes: the first save is still in flight.
  render(<ProxyCaPathSettingField value="" onCommit={onCommit} />)
  const input = screen.getByRole('textbox')

  fireEvent.change(input, { target: { value: '/a.pem' } })
  fireEvent.blur(input)
  fireEvent.change(input, { target: { value: '' } })
  fireEvent.blur(input)

  expect(onCommit.mock.calls).toEqual([['/a.pem'], ['']])
})

it('describes the input with the validation error that marks it invalid', () => {
  render(<ProxyCaPathSettingField value="" onCommit={() => {}} />)
  const input = screen.getByRole('textbox')

  fireEvent.change(input, { target: { value: 'relative.pem' } })
  fireEvent.blur(input)

  expect(input.getAttribute('aria-invalid')).toBe('true')
  const describedBy = input.getAttribute('aria-describedby')
  expect(describedBy && document.getElementById(describedBy)?.textContent).toBe(
    PROXY_CA_PATH_FAILURE_COPY.notAbsolute
  )
})

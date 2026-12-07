// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { expect, it } from 'vitest'
import { useTypeAheadCombobox } from './use-type-ahead-combobox'

it('clears explicit armed state on close so reopening with empty query starts on the default row', () => {
  const keys = ['host-a', 'host-b', 'host-c']
  const { result } = renderHook(() => useTypeAheadCombobox(() => keys))

  act(() => {
    result.current.handleOpenChange(true)
  })
  expect(result.current.armedKey).toBe('host-a')

  act(() => {
    result.current.moveArm(1)
  })
  expect(result.current.armedKey).toBe('host-b')

  act(() => {
    result.current.close()
  })
  act(() => {
    result.current.handleOpenChange(true)
  })
  expect(result.current.armedKey).toBe('host-a')
})

import { isValidElement } from 'react'
import { expect, it } from 'vitest'
import { HOST_MARK, noWrapHost } from './resource-usage-host-recovery'

it('keeps every host mention on one line and leaves a host-less translation as it was', () => {
  const parts = noWrapHost(`a${HOST_MARK}b${HOST_MARK}`, 'build-box')
  expect(parts.map((p) => (isValidElement(p) ? 'HOST' : p)).join('|')).toBe('a|HOST|b|HOST|')
  expect(noWrapHost('No host here', 'build-box')).toEqual(['No host here'])
})

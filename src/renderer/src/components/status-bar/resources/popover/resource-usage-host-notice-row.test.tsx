import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { HOST_MARK, noWrapHost } from './resource-usage-host-notice-row'

it('keeps every host mention on one line and leaves a host-less translation as it was', () => {
  const span = '<span class="whitespace-nowrap">build-box</span>'
  const node = noWrapHost(`a${HOST_MARK}b${HOST_MARK}`, 'build-box')
  expect(renderToStaticMarkup(<>{node}</>)).toBe(`a${span}b${span}`)
  expect(noWrapHost('No host here', 'build-box')).toBe('No host here')
})

// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { ConnectorPageBrowserPicker } from './ConnectorPageBrowserPicker'

afterEach(() => vi.unstubAllGlobals())

it('discards canceled and failed lazy sign-in URLs and can retry', async () => {
  const url = 'https://example.test/authorize'
  const opened: string[] = []
  vi.stubGlobal('api', { shell: { openUrl: async (target: string) => void opened.push(target) } })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const container = document.createElement('div')
  const root = createRoot(container)
  const deferred = Promise.withResolvers<string>()
  const getUrl = vi
    .fn<() => Promise<string | null>>()
    .mockReturnValueOnce(deferred.promise)
    .mockRejectedValueOnce(new Error('The host refused to create a URL'))
    .mockResolvedValueOnce('file:///example.txt')
    .mockResolvedValueOnce(url)
  const render = (hostId: 'local' | 'runtime:other') => {
    act(() =>
      root.render(
        <ConnectorPageBrowserPicker
          bot={{ id: 'bot', hostId }}
          getUrl={getUrl}
          service="Connector"
          label="Sign in"
          choices={['regular']}
        />
      )
    )
  }
  const launch = async () => {
    await act(async () => container.querySelector('button')!.click())
  }
  try {
    render('local')
    await launch()
    render('runtime:other')
    expect(opened).toEqual([])
    await launch()
    expect(opened).toEqual([])
    await launch()
    expect(opened).toEqual([])
    await launch()
    expect(opened).toEqual([url])
    await act(async () => deferred.resolve(url))
    expect(opened).toEqual([url])
  } finally {
    act(() => root.unmount())
  }
})

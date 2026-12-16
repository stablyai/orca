import { expect, it } from 'vitest'
import { usePluginViewCaptureStore } from './plugin-view-capture'

it('only accepts width corrections from the active capture', () => {
  const { begin, setPanelWidth, end } = usePluginViewCaptureStore.getState()
  try {
    begin({ owner: 'first', panelWidth: 380, dark: null })
    setPanelWidth(381, 'first')
    expect(usePluginViewCaptureStore.getState().panelWidth).toBe(381)

    begin({ owner: 'second', panelWidth: null, dark: null })
    setPanelWidth(381, 'first')
    expect(usePluginViewCaptureStore.getState().panelWidth).toBeNull()

    end('second')
    setPanelWidth(381, 'first')
    expect(usePluginViewCaptureStore.getState().panelWidth).toBeNull()
  } finally {
    end()
  }
})

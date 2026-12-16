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

it('teardown invalidates a pending shot before it can claim the panel', () => {
  const { reserve, owns, begin, end } = usePluginViewCaptureStore.getState()
  try {
    reserve('pending')
    expect(owns('pending')).toBe(true)
    expect(usePluginViewCaptureStore.getState().capturing).toBe(false)
    end('pending')
    expect(owns('pending')).toBe(false)

    begin({ owner: 'next', panelWidth: 380, dark: null })
    end('pending')
    expect(owns('next')).toBe(true)
    expect(usePluginViewCaptureStore.getState().panelWidth).toBe(380)
  } finally {
    end()
  }
})

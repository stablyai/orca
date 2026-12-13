import { describe, expect, it } from 'vitest'
import {
  resolveWindowControlsWidth,
  shouldRenderCustomWindowControls
} from './desktop-window-chrome'

describe('shouldRenderCustomWindowControls', () => {
  it('leaves Windows caption buttons to the native overlay', () => {
    expect(shouldRenderCustomWindowControls({ platform: 'win32', isWebClient: false })).toBe(false)
  })

  it('draws controls for frameless Linux but never in a paired web client', () => {
    expect(shouldRenderCustomWindowControls({ platform: 'linux', isWebClient: false })).toBe(true)
    expect(shouldRenderCustomWindowControls({ platform: 'linux', isWebClient: true })).toBe(false)
  })
})

describe('resolveWindowControlsWidth', () => {
  it('divides the fixed-DIP Windows overlay width by UI zoom', () => {
    expect(resolveWindowControlsWidth({ platform: 'win32', isWebClient: false })).toBe(
      'calc(138px / var(--ui-zoom-factor, 1))'
    )
  })

  it('reserves nothing on macOS or in a web client', () => {
    expect(resolveWindowControlsWidth({ platform: 'darwin', isWebClient: false })).toBe('0px')
    expect(resolveWindowControlsWidth({ platform: 'win32', isWebClient: true })).toBe('0px')
  })
})

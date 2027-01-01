import { describe, expect, it, vi } from 'vitest'

vi.mock('react-native', () => ({}))

import { resolveIosRouteModalProps } from './route-modal'

describe('resolveIosRouteModalProps', () => {
  it('pins full-window iOS modals to live window bounds and defaults all app orientations', () => {
    expect(
      resolveIosRouteModalProps({
        width: 951,
        height: 669,
        transparent: true
      })
    ).toEqual({
      supportedOrientations: ['portrait', 'portrait-upside-down', 'landscape'],
      style: { flex: 0, width: 951, height: 669 }
    })

    // Tracks live window size changes (e.g. fold or iPad Split View resize) on subsequent renders.
    expect(
      resolveIosRouteModalProps({
        width: 540,
        height: 795.5,
        presentationStyle: 'fullScreen'
      })
    ).toEqual({
      supportedOrientations: ['portrait', 'portrait-upside-down', 'landscape'],
      style: { flex: 0, width: 540, height: 795.5 }
    })
  })

  it('preserves caller style and explicit supportedOrientations', () => {
    const callerStyle = { backgroundColor: '#000' }
    expect(
      resolveIosRouteModalProps({
        width: 402,
        height: 874,
        presentationStyle: 'overFullScreen',
        supportedOrientations: ['portrait'],
        style: callerStyle
      })
    ).toEqual({
      supportedOrientations: ['portrait'],
      style: [callerStyle, { flex: 0, width: 402, height: 874 }]
    })
  })

  it('leaves non-full-window sheet presentation styles unpinned unless transparent forces overFullScreen', () => {
    const callerStyle = { opacity: 0.9 }
    expect(
      resolveIosRouteModalProps({
        width: 1180,
        height: 820,
        presentationStyle: 'pageSheet',
        style: callerStyle
      })
    ).toEqual({
      supportedOrientations: ['portrait', 'portrait-upside-down', 'landscape'],
      style: callerStyle
    })

    expect(
      resolveIosRouteModalProps({
        width: 1180,
        height: 820,
        presentationStyle: 'formSheet'
      })
    ).toEqual({
      supportedOrientations: ['portrait', 'portrait-upside-down', 'landscape'],
      style: undefined
    })

    // Native RCTModalHostViewComponentView maps transparent=true to UIModalPresentationOverFullScreen.
    expect(
      resolveIosRouteModalProps({
        width: 540,
        height: 795.5,
        transparent: true,
        presentationStyle: 'pageSheet'
      })
    ).toEqual({
      supportedOrientations: ['portrait', 'portrait-upside-down', 'landscape'],
      style: { flex: 0, width: 540, height: 795.5 }
    })
  })

  it('falls back without pinning when window dimensions are non-positive or non-finite', () => {
    expect(resolveIosRouteModalProps({ width: 0, height: 820, transparent: true }).style).toBe(
      undefined
    )
    expect(resolveIosRouteModalProps({ width: 540, height: -1, transparent: true }).style).toBe(
      undefined
    )
    expect(
      resolveIosRouteModalProps({ width: Number.NaN, height: 820, transparent: true }).style
    ).toBe(undefined)
  })
})

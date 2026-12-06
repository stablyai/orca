import { createElement, StrictMode } from 'react'
import type { AccessibilityInfo } from 'react-native'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import { MobileFilePreviewShareStatus } from './MobileFilePreviewShareStatus'

const native = vi.hoisted(() => {
  const announcements: Parameters<typeof AccessibilityInfo.announceForAccessibilityWithOptions>[] =
    []
  return { platform: { OS: 'ios' }, announcements }
})

vi.mock('react-native', () => ({
  AccessibilityInfo: {
    announceForAccessibility: (message: string) => native.announcements.push([message, {}]),
    announceForAccessibilityWithOptions: (
      ...announcement: (typeof native.announcements)[number]
    ) => {
      native.announcements.push(announcement)
    }
  },
  ActivityIndicator: 'ActivityIndicator',
  Platform: native.platform,
  StyleSheet: { create: <T>(styles: T) => styles },
  Text: 'Text',
  View: 'View'
}))

vi.mock('../../components/feedback/MobileStateView', () => ({ MobileStateButton: () => null }))

it('queues each nonempty status transition once on iOS and defers to Android’s live region', () => {
  let renderer: ReactTestRenderer | undefined
  const render = (busy: boolean, message?: string) => {
    const status = createElement(
      StrictMode,
      null,
      createElement(MobileFilePreviewShareStatus, {
        busy,
        failure: message === undefined ? null : { message, retryable: true },
        cancel: () => {},
        onPress: () => {}
      })
    )
    act(() => {
      if (renderer) {
        renderer.update(status)
      } else {
        renderer = create(status)
      }
    })
  }

  try {
    render(true)
    render(true)
    render(false, 'Share failed')
    render(false, 'Share failed')
    render(false, '')
    render(false)
    render(false, 'Share failed')

    act(() => renderer?.unmount())
    renderer = undefined
    native.platform.OS = 'android'
    render(true)
    render(false, 'Share failed')

    expect(native.announcements).toEqual([
      ['Preparing file to share…', { queue: true }],
      ['Share failed', { queue: true }],
      ['Share failed', { queue: true }]
    ])
  } finally {
    act(() => renderer?.unmount())
  }
})

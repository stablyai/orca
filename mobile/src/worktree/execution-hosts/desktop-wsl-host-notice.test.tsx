import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DesktopWslHostNoticeLine } from './desktop-wsl-host-notice'
import type { DesktopWslHostGap } from './server-host-health'

vi.mock('react-native', () => ({
  Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios },
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Text: 'Text',
  View: 'View'
}))

const calls: { key: string; options?: Record<string, unknown> }[] = []
vi.mock('../../i18n/use-mobile-translation', () => ({
  useMobileTranslation:
    () =>
    (key: string, fallback: string, options?: Record<string, unknown>): string => {
      calls.push({ key, options })
      return key === 'worktree.desktopWslHostNotice.distroHost'
        ? `distro:${String(options?.distro)}`
        : fallback
    }
}))

// The host each reason line was asked to name.
function namedHosts(gaps: DesktopWslHostGap[]): unknown[] {
  calls.length = 0
  act(() => {
    renderer = create(
      createElement(DesktopWslHostNoticeLine, { gaps, computerName: 'Workstation' })
    )
  })
  return calls
    .filter((call) => call.options && 'host' in call.options)
    .map((call) => call.options?.host)
}

let renderer: ReactTestRenderer | null = null
afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
})

describe('DesktopWslHostNoticeLine', () => {
  it('names an older desktop’s host by its label as is', () => {
    expect(
      namedHosts([{ hostId: 'runtime:env-wsl', label: 'Ubuntu (WSL)', reason: 'stopped' }])
    ).toEqual(['Ubuntu (WSL)'])
  })

  it('names a host by its distro when the desktop sends one', () => {
    expect(
      namedHosts([
        {
          hostId: 'runtime:env-wsl',
          label: 'Ubuntu (WSL)',
          distro: 'Ubuntu',
          reason: 'unavailable'
        }
      ])
    ).toEqual(['distro:Ubuntu'])
  })
})

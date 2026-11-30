import { createElement } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MobileWebShellSessionState } from '../session/mobile-web-shell-session-contract'
import { shellNoticeSlot, useShellNoticeBanner } from './shell-notice-slot'

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() }
}))
const announce = vi.hoisted(() => vi.fn())
const platform = vi.hoisted(() => ({ OS: 'ios' }))
vi.mock('react-native', () => ({
  AccessibilityInfo: { announceForAccessibilityWithOptions: announce },
  Pressable: 'Pressable',
  Text: 'Text',
  View: 'View',
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Platform: platform,
  Appearance: { getColorScheme: () => 'light', addChangeListener: () => ({ remove: () => {} }) }
}))
vi.mock('lucide-react-native', () => ({ X: 'X' }))

const { HostRouteNoticeBanner } =
  await import('../../components/host-connection/HostRouteNoticeBanner')

const READY: MobileWebShellSessionState = {
  kind: 'ready',
  generationDirectory: 'file:///gen/a',
  sessionId: 'page-1',
  buildId: 'a'.repeat(64),
  totalBytes: 1,
  elapsedMs: 1,
  compat: {
    schemaVersion: 1,
    runtimeProtocolVersion: 1,
    minCompatibleRuntimeProtocolVersion: 0,
    pageVersion: 1
  }
}
const view = (notice: { id: number; dismissed: boolean } | null, epoch = 3) => ({ epoch, notice })

describe('one banner slot', () => {
  it('T-X5a: a visible update notice wins over the route notice', () => {
    expect(
      shellNoticeSlot({
        state: READY,
        noticeView: view({ id: 1, dismissed: false }),
        routeNotice: 'Update Orca on Desk',
        routeNoticeDismissedFor: null
      })
    ).toEqual({ kind: 'update', epoch: 3, id: 1 })
  })

  it('T-X5b / T-X5c: a dismissed or cleared update notice reveals the pending route notice', () => {
    for (const noticeView of [view({ id: 1, dismissed: true }), view(null)]) {
      expect(
        shellNoticeSlot({
          state: READY,
          noticeView,
          routeNotice: 'Update Orca on Desk',
          routeNoticeDismissedFor: null
        })
      ).toEqual({ kind: 'route', message: 'Update Orca on Desk', sessionId: 'page-1' })
    }
  })

  it('T-X5d / T-X2b: a dismissed route notice leaves the slot empty, and a dismissed clear changes nothing', () => {
    const dismissed = shellNoticeSlot({
      state: READY,
      noticeView: view({ id: 1, dismissed: true }),
      routeNotice: 'Update Orca on Desk',
      routeNoticeDismissedFor: 'page-1'
    })
    const cleared = shellNoticeSlot({
      state: READY,
      noticeView: view(null),
      routeNotice: 'Update Orca on Desk',
      routeNoticeDismissedFor: 'page-1'
    })
    expect(dismissed).toBeNull()
    expect(cleared).toBeNull()
  })

  it('T-X5e: never outside ready, and never for an empty route notice', () => {
    for (const state of [{ kind: 'checking' }, { kind: 'offline' }] as const) {
      expect(
        shellNoticeSlot({
          state,
          noticeView: view({ id: 1, dismissed: false }),
          routeNotice: 'x',
          routeNoticeDismissedFor: null
        })
      ).toBeNull()
    }
    expect(
      shellNoticeSlot({
        state: READY,
        noticeView: view(null),
        routeNotice: '',
        routeNoticeDismissedFor: null
      })
    ).toBeNull()
  })

  it('T-X2a: an automatic clear empties the slot in the same render', () => {
    const before = shellNoticeSlot({
      state: READY,
      noticeView: view({ id: 1, dismissed: false }),
      routeNotice: undefined,
      routeNoticeDismissedFor: null
    })
    const after = shellNoticeSlot({
      state: READY,
      noticeView: view(null),
      routeNotice: undefined,
      routeNoticeDismissedFor: null
    })
    expect(before).not.toBeNull()
    expect(after).toBeNull()
  })
})

describe('dismiss hit target', () => {
  let renderer: ReactTestRenderer | null = null
  afterEach(() => {
    act(() => renderer?.unmount())
    renderer = null
  })

  function dismissControl(dismissHitTarget?: 'compact' | 'minimum'): ReactTestInstance {
    act(() => {
      renderer = create(
        createElement(HostRouteNoticeBanner, {
          message: "Couldn't update. Using the last working version.",
          tone: 'failure',
          onDismiss: () => {},
          ...(dismissHitTarget === undefined ? {} : { dismissHitTarget })
        })
      )
    })
    return renderer!.root.find(
      (node) =>
        node.props.accessibilityLabel === 'Dismiss notice' && node.props.onPress !== undefined
    )
  }

  const styleOf = (node: ReactTestInstance) => {
    const style = node.props.style
    return [typeof style === 'function' ? style({ pressed: false }) : style].flat(3).filter(Boolean)
  }

  it('T-N4 (frame): the shell’s minimum target is a real 44 × 44 frame without hit slop', () => {
    const control = dismissControl('minimum')
    expect(control.props.hitSlop).toBeUndefined()
    expect(Object.assign({}, ...styleOf(control))).toMatchObject({
      minWidth: 44,
      minHeight: 44,
      // UI-3: the X sits on the compact banners' column.
      marginEnd: -10
    })
    expect(control.props.accessibilityRole).toBe('button')
  })

  it('OD-T2: other callers keep the compact control unchanged', () => {
    const control = dismissControl()
    expect(control.props.hitSlop).toBe(8)
    expect(Object.assign({}, ...styleOf(control))).toEqual({ padding: 4 })
  })

  it('a failure banner is an alert carrying the neutral line', () => {
    dismissControl('minimum')
    const alert = renderer!.root.find((node) => node.props.accessibilityRole === 'alert')
    expect(alert.find((node) => String(node.type) === 'Text').props.children).toBe(
      "Couldn't update. Using the last working version."
    )
  })
})

describe('T-F8: localized copy', () => {
  it('every catalog carries the banner key, with English matching the source fallback', async () => {
    const { readdirSync, readFileSync } = await import('node:fs')
    const directory = new URL('../../i18n/locales/', import.meta.url)
    const files = readdirSync(directory).filter((name) => name.endsWith('.json'))
    expect(files.length).toBeGreaterThan(5)
    for (const name of files) {
      const catalog = JSON.parse(readFileSync(new URL(name, directory), 'utf8'))
      const line: unknown = catalog.mobileWebShell?.updateNotice?.failed
      expect([name, typeof line]).toEqual([name, 'string'])
      if (name === 'en.json') {
        expect(line).toBe("Couldn't update. Using the last working version.")
      }
    }
  })
})

describe('UI-1 / UI-2: announcement and reveal', () => {
  type Banner = ReturnType<typeof useShellNoticeBanner>
  const seen: Banner[] = []
  function Probe(props: {
    noticeView: { epoch: number; notice: { id: number; dismissed: boolean } | null }
    routeNotice?: string
    dismissNotice?: (epoch: number, id: number) => void
  }) {
    seen.push(
      useShellNoticeBanner({
        state: READY,
        noticeView: props.noticeView,
        routeNotice: props.routeNotice,
        dismissNotice: props.dismissNotice ?? (() => {})
      })
    )
    return null
  }
  let renderer: ReactTestRenderer | null = null
  afterEach(() => {
    act(() => renderer?.unmount())
    renderer = null
    seen.length = 0
    announce.mockClear()
    platform.OS = 'ios'
  })

  it('announces once per appearance on iOS, again for a new episode and on the route reveal', () => {
    const shown = view({ id: 1, dismissed: false })
    act(() => {
      renderer = create(
        createElement(Probe, { noticeView: shown, routeNotice: 'Update Orca on Desk' })
      )
    })
    expect(announce).toHaveBeenCalledTimes(1)
    expect(announce).toHaveBeenLastCalledWith("Couldn't update. Using the last working version.", {
      queue: true
    })
    // An unrelated render (a new callback identity) says nothing.
    act(() => {
      renderer?.update(
        createElement(Probe, {
          noticeView: shown,
          routeNotice: 'Update Orca on Desk',
          dismissNotice: () => {}
        })
      )
    })
    expect(announce).toHaveBeenCalledTimes(1)
    expect(seen.at(-1)?.kind).toBe('update')
    // Dismissing reveals the route notice: a new kind, announced once.
    act(() => {
      renderer?.update(
        createElement(Probe, {
          noticeView: view({ id: 1, dismissed: true }),
          routeNotice: 'Update Orca on Desk'
        })
      )
    })
    expect(seen.at(-1)?.kind).toBe('route')
    expect(announce).toHaveBeenCalledTimes(2)
    expect(announce).toHaveBeenLastCalledWith('Update Orca on Desk', { queue: true })
    // A later episode of the same line is a new appearance.
    act(() => {
      renderer?.update(createElement(Probe, { noticeView: view({ id: 2, dismissed: false }) }))
    })
    expect(announce).toHaveBeenCalledTimes(3)
  })

  it('leaves Android to its live region', () => {
    platform.OS = 'android'
    act(() => {
      renderer = create(createElement(Probe, { noticeView: view({ id: 1, dismissed: false }) }))
    })
    expect(announce).not.toHaveBeenCalled()
  })
})

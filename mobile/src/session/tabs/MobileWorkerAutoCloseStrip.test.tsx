import { createElement, type ReactNode } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WorkerAutoCloseState } from '../../../../src/shared/orchestration/workers/worker-auto-close'
import { HostRouteNoticeBanner } from '../../components/host-connection/HostRouteNoticeBanner'
import { applyMobileColorScheme, paletteForScheme, radii } from '../../theme/mobile-theme'
import type { MobileSessionController } from '../use-mobile-session-controller'
import { MobileWorkerAutoCloseStrip } from './MobileWorkerAutoCloseStrip'

vi.mock('react-native', () => ({
  View: 'View',
  Text: 'Text',
  Pressable: 'Pressable',
  Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios },
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  useColorScheme: () => 'dark',
  AppState: { addEventListener: () => ({ remove() {} }) },
  Appearance: { getColorScheme: () => 'dark', addChangeListener: () => ({ remove() {} }) }
}))
vi.mock(
  'lucide-react-native',
  () => new Proxy({}, { get: (_, name) => String(name), has: () => true })
)
vi.mock('../../components/motion/AutoHeight', () => ({
  Presence: ({ children }: { children: ReactNode }) => children
}))
vi.mock('../../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string, params?: Record<string, unknown>) =>
    params?.countdown === undefined
      ? fallback
      : fallback.replace('{{countdown}}', String(params.countdown))
}))

const mockAutoClose =
  vi.fn<() => { state: WorkerAutoCloseState | null; nowMs: number; keepOpen: () => void }>()
vi.mock('./mobile-worker-auto-close', () => ({
  workerSubjectOf: () => ({ sessionId: 'worker-session-1' }),
  useMobileWorkerAutoClose: () => mockAutoClose()
}))

let tree: ReactTestRenderer | null = null

afterEach(() => {
  const mounted = tree
  if (mounted) {
    act(() => mounted.unmount())
  }
  tree = null
  mockAutoClose.mockReset()
  applyMobileColorScheme('dark')
})

const isHost = (node: { type: unknown }, name: string): boolean => node.type === name

function styleOf(node: ReactTestInstance): Record<string, unknown> {
  const style = node.props.style
  const resolved = typeof style === 'function' ? style({ pressed: false }) : style
  return Object.assign({}, ...[resolved].flat(Infinity).filter(Boolean))
}

function makeController(): MobileSessionController {
  const stub: Pick<
    MobileSessionController,
    'client' | 'connState' | 'sessionTabs' | 'activeSessionTabId'
  > = {
    client: null,
    connState: 'connected',
    sessionTabs: [
      {
        type: 'agent-session',
        id: 'tab-1',
        sessionId: 'worker-session-1',
        title: 'Fix login timeout',
        agent: 'claude',
        isActive: true
      }
    ],
    activeSessionTabId: 'tab-1'
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: MobileWorkerAutoCloseStrip only reads client, connState, sessionTabs, and activeSessionTabId.
  return stub as MobileSessionController
}

describe('MobileWorkerAutoCloseStrip', () => {
  it.each(['dark', 'light'] as const)(
    'renders the inverted square Worker badge before its countdown and invokes Keep open (%s)',
    (scheme) => {
      applyMobileColorScheme(scheme)
      const palette = paletteForScheme(scheme)
      const keepOpen = vi.fn()
      mockAutoClose.mockReturnValue({
        state: { kept: false, closesAt: '2026-11-17T12:02:00.000Z' },
        nowMs: Date.parse('2026-11-17T12:00:00.000Z'),
        keepOpen
      })

      act(() => {
        tree = create(createElement(MobileWorkerAutoCloseStrip, { controller: makeController() }))
      })

      const badge = tree!.root.findByProps({ testID: 'notice-banner-badge' })
      expect(badge.props.accessible).toBe(true)
      expect(badge.props.accessibilityLabel).toBe('Orchestration worker')
      expect(styleOf(badge)).toMatchObject({
        borderRadius: radii.mark,
        backgroundColor: palette.textPrimary,
        flexShrink: 0
      })

      const badgeText = badge.find((node) => isHost(node, 'Text'))
      expect(badgeText.props.children).toBe('Worker')
      expect(styleOf(badgeText)).toMatchObject({
        color: palette.bgBase,
        fontWeight: '600'
      })

      const texts = tree!.root.findAll((node) => isHost(node, 'Text')).map((n) => n.props.children)
      expect(texts).toEqual(['Worker', 'Closes in 2:00', 'Keep open'])

      const body = tree!.root.find(
        (node) => isHost(node, 'View') && styleOf(node).flexWrap === 'wrap'
      )
      expect(body).toBeTruthy()

      const keepOpenButton = tree!.root.find(
        (node) => isHost(node, 'Pressable') && node.props.accessibilityRole === 'button'
      )
      expect(styleOf(keepOpenButton)).toMatchObject({
        flexShrink: 0,
        minHeight: 44
      })
      act(() => {
        keepOpenButton.props.onPress()
      })
      expect(keepOpen).toHaveBeenCalledTimes(1)
    }
  )

  it('stays hidden while the worker still works', () => {
    mockAutoClose.mockReturnValue({
      state: { kept: false, closesAt: null },
      nowMs: Date.parse('2026-11-17T12:00:00.000Z'),
      keepOpen: vi.fn()
    })

    act(() => {
      tree = create(createElement(MobileWorkerAutoCloseStrip, { controller: makeController() }))
    })

    expect(tree!.toJSON()).toBeNull()
  })

  it('shows the Worker badge with countdown once the worker finishes', () => {
    mockAutoClose.mockReturnValue({
      state: { kept: false, closesAt: '2026-11-17T12:02:00.000Z' },
      nowMs: Date.parse('2026-11-17T12:00:18.000Z'),
      keepOpen: vi.fn()
    })

    act(() => {
      tree = create(createElement(MobileWorkerAutoCloseStrip, { controller: makeController() }))
    })

    const texts = tree!.root.findAll((node) => isHost(node, 'Text')).map((n) => n.props.children)
    expect(texts).toEqual(['Worker', 'Closes in 1:42', 'Keep open'])
  })

  it('omits the Worker badge for a child terminal bound to a worker', () => {
    mockAutoClose.mockReturnValue({
      state: {
        kept: false,
        closesAt: '2026-11-17T12:02:00.000Z',
        boundTo: {
          paneKey: 'tab-worker:leaf-1',
          worktreeId: null,
          name: 'Fix login timeout',
          agent: 'claude'
        }
      },
      nowMs: Date.parse('2026-11-17T12:00:18.000Z'),
      keepOpen: vi.fn()
    })

    act(() => {
      tree = create(createElement(MobileWorkerAutoCloseStrip, { controller: makeController() }))
    })

    expect(tree!.root.findAllByProps({ testID: 'notice-banner-badge' })).toHaveLength(0)
    const texts = tree!.root.findAll((node) => isHost(node, 'Text')).map((n) => n.props.children)
    expect(texts).toEqual(['Closes in 1:42', 'Keep open'])
  })

  it('hides the banner when kept open or when the tab is not a temporary worker', () => {
    mockAutoClose.mockReturnValue({
      state: { kept: true },
      nowMs: Date.parse('2026-11-17T12:00:00.000Z'),
      keepOpen: vi.fn()
    })

    act(() => {
      tree = create(createElement(MobileWorkerAutoCloseStrip, { controller: makeController() }))
    })
    expect(tree!.toJSON()).toBeNull()

    mockAutoClose.mockReturnValue({
      state: null,
      nowMs: Date.parse('2026-11-17T12:00:00.000Z'),
      keepOpen: vi.fn()
    })
    act(() => {
      tree!.update(createElement(MobileWorkerAutoCloseStrip, { controller: makeController() }))
    })
    expect(tree!.toJSON()).toBeNull()
  })

  it('keeps dismiss pinned outside the wrapping body for existing HostRouteNoticeBanner callers', () => {
    const onDismiss = vi.fn()
    act(() => {
      tree = create(
        createElement(HostRouteNoticeBanner, {
          message: "The agent started, but the prompt wasn't sent.",
          action: { label: 'Copy prompt', onPress: vi.fn() },
          onDismiss
        })
      )
    })

    expect(tree!.root.findAllByProps({ testID: 'notice-banner-badge' })).toHaveLength(0)
    const banner = tree!.root.find((node) => isHost(node, 'View'))
    const directChildren = banner.children.filter(
      (child): child is ReactTestInstance => typeof child !== 'string'
    )
    expect(directChildren).toHaveLength(2)
    expect(isHost(directChildren[0], 'View')).toBe(true)
    expect(isHost(directChildren[1], 'Pressable')).toBe(true)
    expect(directChildren[1].props.accessibilityLabel).toBe('Dismiss notice')
  })
})

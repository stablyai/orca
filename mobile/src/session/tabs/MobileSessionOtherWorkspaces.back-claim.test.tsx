import { useRef, useState } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createBridgeRpcClient } from '../../mobile-web-shell/bridge/bridge-rpc-client'
import { BRIDGE_PROTOCOL_VERSION } from '../../mobile-web-shell/bridge/protocol/bridge-frame-fields'
import { createBridgeInitFrame } from '../../mobile-web-shell/bridge/protocol/bridge-init-frame'
import { RpcClientProvider } from '../../transport/connection/client-context.web'
import { useRouteHandoff } from '../../navigation/route-handoff'
import { useMobileSessionMarkdownActions } from '../../files/session-documents/use-mobile-session-markdown-actions'
import type {
  DirtyMarkdownDraft,
  MarkdownDocState
} from '../../files/session-documents/session-document-state'
import type { MobileSessionTab } from './mobile-session-tabs'
import { useMobileSessionSidebar } from './use-mobile-session-sidebar'
import { MobileSessionOtherWorkspaces } from './MobileSessionOtherWorkspaces'

const expoRouter = vi.hoisted(() => ({
  canGoBack: true,
  back: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
  navigate: vi.fn(),
  dismissTo: vi.fn(),
  prefetch: vi.fn()
}))

vi.mock('expo-router', () => ({
  usePathname: () => '/h/host-1/session/wt-1',
  useRouter: () => ({
    canGoBack: () => expoRouter.canGoBack,
    back: expoRouter.back,
    push: expoRouter.push,
    replace: expoRouter.replace,
    navigate: expoRouter.navigate,
    dismissTo: expoRouter.dismissTo,
    prefetch: expoRouter.prefetch
  }),
  useNavigation: () => ({
    getState: () => ({
      key: 'host-stack',
      index: 1,
      routeNames: ['session/[worktreeId]'],
      routes: []
    }),
    getParent: () => undefined,
    dispatch: vi.fn()
  })
}))

vi.mock('../../navigation/route-handoff', () => import('../../navigation/route-handoff.web'))
vi.mock('../../navigation/use-back-claim', () => import('../../navigation/use-back-claim.web'))

vi.mock('react-native', () => ({
  Platform: { OS: 'web', select: (o: Record<string, unknown>) => o.web },
  Keyboard: { dismiss: vi.fn() },
  StyleSheet: { create: (x: unknown) => x, hairlineWidth: 1 },
  Text: 'Text',
  View: 'View',
  Pressable: 'Pressable'
}))

vi.mock('react-native-gesture-handler', () => {
  const pan = () => {
    const chain = {
      runOnJS: () => chain,
      enabled: () => chain,
      activeOffsetX: () => chain,
      failOffsetY: () => chain,
      onStart: () => chain,
      onUpdate: () => chain,
      onEnd: () => chain
    }
    return chain
  }
  return { Gesture: { Pan: pan } }
})

vi.mock('react-native-reanimated', () => ({
  ReduceMotion: { Never: 'never' },
  cancelAnimation: vi.fn(),
  runOnJS: (fn: (...args: unknown[]) => unknown) => fn,
  useSharedValue: <T,>(value: T) => ({ value }),
  withSpring: (value: number, _cfg?: unknown, cb?: (finished?: boolean) => void) => {
    cb?.(true)
    return value
  },
  withTiming: (value: number, _cfg?: unknown, cb?: (finished?: boolean) => void) => {
    cb?.(true)
    return value
  }
}))

vi.mock('../../platform/accessibility/use-reduced-motion', () => ({
  useReduceMotion: () => false
}))
vi.mock('../../components/motion/sheet-motion-values', () => ({
  REDUCED_MOTION_FADE_MS: 120,
  SETTLE_SPRING: {}
}))
vi.mock('../../platform/clipboard/clipboard', () => ({
  useClipboardWriter: () => ({ writeText: vi.fn() })
}))
vi.mock('../../navigation/workspace-execution-host', () => ({
  useWorkspaceExecutionHost: () => undefined
}))
vi.mock('../../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string) => fallback
}))
vi.mock('../../theme/themed-styles', () => ({
  themedStyleSheet: (fn: (colors: Record<string, string>) => unknown) => fn,
  useThemedStyles: () => new Proxy({}, { get: () => ({}) })
}))
vi.mock('../../theme/use-mobile-color-scheme', () => ({
  useMobileColors: () => new Proxy({}, { get: () => '#fff' })
}))
vi.mock('./use-cached-host-worktrees', () => ({
  useCachedHostWorktrees: () => []
}))
vi.mock('./MobileSessionSidebarRow', () => ({
  SIDEBAR_MARK_SIZE: 24,
  SidebarLabel: 'SidebarLabel',
  SidebarRow: 'SidebarRow',
  SidebarRowAsk: 'SidebarRowAsk',
  SidebarRowMark: 'SidebarRowMark',
  SidebarRowText: 'SidebarRowText'
}))
vi.mock('../../components/nav-bar/NavBarButton', () => ({
  NavBarBadge: 'NavBarBadge'
}))

let tree: ReactTestRenderer | null = null

afterEach(() => {
  act(() => tree?.unmount())
  tree = null
  expoRouter.canGoBack = true
  vi.clearAllMocks()
})

function mountSession(wideLayout: boolean) {
  let deliverFromShell: ((json: string) => void) | null = null
  const client = createBridgeRpcClient({
    send: () => {},
    onMessage: (listener) => {
      deliverFromShell = listener
      return () => {
        deliverFromShell = null
      }
    }
  })
  deliverFromShell!(
    JSON.stringify(
      createBridgeInitFrame({
        sessionId: 'sess-1',
        buildId: 'test-build',
        connection: {
          state: 'connected',
          reconnectAttempt: 0,
          lastConnectedAt: 1,
          lastInboundAt: 1,
          generation: 1
        },
        route: { pathname: '/h/host-1/session/wt-1', params: {} },
        pageRoutes: ['/h/[hostId]/session/[worktreeId]'],
        granted: ['navigate', 'back-claim'],
        host: { id: 'host-1', name: 'Mac', endpoint: 'wss://example.test', lastConnected: 1 },
        storage: {}
      })
    )
  )

  let handle!: {
    editNote: (next: string) => void
    setStageWidth: (width: number) => void
    toggleSidebar: () => void
    getLeaveDrafts: () => DirtyMarkdownDraft[] | null
    isSidebarDocked: () => boolean
    isSidebarOpen: () => boolean
  }

  function Harness() {
    const router = useRouteHandoff()
    const [markdownDocs, setMarkdownDocs] = useState<Map<string, MarkdownDocState>>(
      () =>
        new Map([
          [
            'note-1',
            {
              status: 'ready',
              content: 'original',
              localContent: 'original',
              baseVersion: 'v1',
              isDirty: false,
              editable: true
            }
          ]
        ])
    )
    const [leaveDrafts, setLeaveDrafts] = useState<DirtyMarkdownDraft[] | null>(null)
    const [discardMarkdownTarget, setDiscardMarkdownTarget] = useState<Extract<
      MobileSessionTab,
      { type: 'markdown' }
    > | null>(null)
    const markdownSaveSeqRef = useRef(new Map<string, number>())
    const markdownSaveInFlightRef = useRef(new Set<string>())

    const actions = useMobileSessionMarkdownActions({
      hostId: 'host-1',
      worktreeId: 'wt-1',
      router,
      standalone: false,
      client: null,
      sessionTabs: [
        {
          type: 'markdown',
          id: 'note-1',
          title: 'Plan.md',
          isActive: true,
          filePath: '/Plan.md',
          relativePath: 'Plan.md',
          isDirty: false,
          documentVersion: 'v1'
        }
      ],
      setMarkdownDocs,
      markdownDocs,
      setDiscardMarkdownTarget,
      discardMarkdownTarget,
      setLeaveDrafts,
      markdownSaveSeqRef,
      markdownSaveInFlightRef,
      showToast: vi.fn(),
      readMarkdownTab: vi.fn(async () => {}),
      dictationLeaveHold: { hold: () => false, holdsLeave: false }
    })

    const sidebar = useMobileSessionSidebar(wideLayout)

    handle = {
      editNote: (next) => actions.updateMarkdownLocalContent('note-1', next),
      setStageWidth: (w) => sidebar.onStageLayout(w),
      toggleSidebar: () => sidebar.toggle(),
      getLeaveDrafts: () => leaveDrafts,
      isSidebarDocked: () => sidebar.docked,
      isSidebarOpen: () => sidebar.open
    }

    return sidebar.shown ? (
      <MobileSessionOtherWorkspaces
        hostId="host-1"
        worktreeId="wt-1"
        now={Date.now()}
        router={router}
        sidebar={sidebar}
      />
    ) : null
  }

  act(() => {
    tree = create(
      <RpcClientProvider client={client}>
        <Harness />
      </RpcClientProvider>
    )
  })

  return {
    get handle() {
      return handle
    },
    pressBack: () => {
      act(() => {
        deliverFromShell?.(JSON.stringify({ v: BRIDGE_PROTOCOL_VERSION, type: 'back' }))
      })
    }
  }
}

describe('docked sidebar Back claim precedence with dirty markdown notes', () => {
  it('keeps the dirty-note leave guard above router.back() when the docked sidebar opens on wide layouts', () => {
    const session = mountSession(true)
    act(() => session.handle.setStageWidth(1000))
    expect(session.handle.isSidebarDocked()).toBe(true)

    act(() => session.handle.editNote('edited content'))
    act(() => session.handle.toggleSidebar())
    expect(session.handle.isSidebarOpen()).toBe(true)

    session.pressBack()

    expect(expoRouter.back).not.toHaveBeenCalled()
    expect(session.handle.getLeaveDrafts()).toEqual([
      { tabId: 'note-1', title: 'Plan.md', content: 'edited content' }
    ])
  })

  it('still allows Back to navigate normally with the docked sidebar open when no note is dirty', () => {
    const session = mountSession(true)
    act(() => session.handle.setStageWidth(1000))
    expect(session.handle.isSidebarDocked()).toBe(true)

    act(() => session.handle.toggleSidebar())
    expect(session.handle.isSidebarOpen()).toBe(true)

    session.pressBack()

    expect(expoRouter.back).toHaveBeenCalledTimes(1)
    expect(session.handle.getLeaveDrafts()).toBeNull()
  })

  it('closes the undocked sidebar first on narrow layouts, then enforces the dirty-note leave guard', () => {
    const session = mountSession(false)
    act(() => session.handle.setStageWidth(390))
    expect(session.handle.isSidebarDocked()).toBe(false)

    act(() => session.handle.editNote('edited on phone'))
    act(() => session.handle.toggleSidebar())
    expect(session.handle.isSidebarOpen()).toBe(true)

    // First Back dismisses the undocked sidebar.
    session.pressBack()
    expect(session.handle.isSidebarOpen()).toBe(false)
    expect(expoRouter.back).not.toHaveBeenCalled()
    expect(session.handle.getLeaveDrafts()).toBeNull()

    // Second Back hits the dirty-note leave guard.
    session.pressBack()
    expect(expoRouter.back).not.toHaveBeenCalled()
    expect(session.handle.getLeaveDrafts()).toEqual([
      { tabId: 'note-1', title: 'Plan.md', content: 'edited on phone' }
    ])
  })
})

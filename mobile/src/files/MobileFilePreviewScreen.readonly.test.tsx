import { createElement, type ReactNode } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { translate } from '../i18n/mobile-i18n'
import type { RpcResponse } from '../transport/rpc/rpc-wire-types'
import type { UnvalidatedRpcRequestPort } from '../transport/rpc/unvalidated-rpc-request-port'
import { MobileFilePreviewScreen } from './MobileFilePreviewScreen'
import {
  mobileFilePreviewShellParams,
  normalizeMobileFilePreviewRouteParams,
  type MobileFilePreviewHref
} from './preview/mobile-file-preview-route'
import {
  saveMobileTerminalArtifactPreview,
  type MobileFilePreviewSource
} from './preview/mobile-file-preview-request'
import { previewSourceFromRoute } from './preview/mobile-file-preview-source'
import { openMobileFileTap } from './session-documents/mobile-file-tap-open'
import { refreshTerminalArtifactSourceAfterGrantFailure } from './terminal-artifacts/mobile-terminal-artifact-grant-refresh'

const capturedBodyProps: Array<{
  editable: boolean
  onTerminalArtifactSourceRefreshed?: (source: unknown) => void
}> = []
const capturedMoreSources: MobileFilePreviewSource[] = []
const capturedEditDraftEditables: boolean[] = []

function readGrantIdParam(params: unknown): string {
  if (
    params &&
    typeof params === 'object' &&
    'grantId' in params &&
    typeof params.grantId === 'string'
  ) {
    return params.grantId
  }
  return ''
}

let activeClient: UnvalidatedRpcRequestPort | null = null

vi.mock('react-native', () => ({
  AccessibilityInfo: {
    isReduceMotionEnabled: async () => false,
    addEventListener: () => ({ remove() {} })
  },
  ActivityIndicator: 'ActivityIndicator',
  Animated: { View: 'AnimatedView' },
  Pressable: (props: { children?: ReactNode | ((state: { pressed: boolean }) => ReactNode) }) =>
    createElement(
      'Pressable',
      props,
      typeof props.children === 'function' ? props.children({ pressed: false }) : props.children
    ),
  ScrollView: 'ScrollView',
  Text: 'Text',
  View: 'View',
  Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios },
  StyleSheet: { create: (x: unknown) => x, hairlineWidth: 1 },
  useColorScheme: () => 'light',
  Appearance: { getColorScheme: () => 'light', addChangeListener: () => ({ remove() {} }) }
}))
vi.mock('react-native-gesture-handler', () => ({ ScrollView: 'ScrollView' }))
vi.mock('react-native-reanimated', () => ({
  default: { View: 'AnimatedView' },
  Easing: { bezier: () => (t: number) => t },
  useAnimatedStyle: () => ({}),
  useSharedValue: (value: number) => ({ value }),
  withTiming: (value: number) => value
}))
vi.mock('react-native-safe-area-context', () => ({
  SafeAreaView: 'SafeAreaView',
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 })
}))
vi.mock(
  'lucide-react-native',
  () => new Proxy({}, { get: (_, name) => String(name), has: () => true })
)
vi.mock('../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => translate
}))
vi.mock('../navigation/workspace-execution-host', () => ({
  useWorkspaceExecutionHost: () => 'local'
}))
vi.mock('../navigation/workspace-route-handoff', () => ({
  useWorkspaceRouteHandoff: () => ({ back: vi.fn(), push: vi.fn(), replace: vi.fn() })
}))
vi.mock('../worktree/execution-hosts/use-workspace-client', () => ({
  useWorkspaceClient: () => ({ client: activeClient, state: 'connected' })
}))
vi.mock('../worktree/execution-hosts/use-route-capability', () => ({
  useRouteCapability: () => true
}))
vi.mock('./preview/use-mobile-file-preview-retry', () => ({
  useMobileFilePreviewRetry: (_h: unknown, _p: unknown, _s: unknown, load: () => void) => load
}))
vi.mock('./preview/use-mobile-file-preview-back', () => ({
  useMobileFilePreviewBack: () => ({
    confirmingDiscard: false,
    requestBack: vi.fn(),
    stay: vi.fn(),
    discard: vi.fn()
  })
}))
vi.mock('./preview/MobileFilePreviewDiscardModal', () => ({
  MobileFilePreviewDiscardModal: () => null
}))
vi.mock('./preview/MobileFilePreviewMoreButton', () => ({
  MobileFilePreviewMoreButton: (props: { source: MobileFilePreviewSource }) => {
    capturedMoreSources.push(props.source)
    return createElement('MoreButton', { source: props.source })
  }
}))
vi.mock('./attachments/MobileChatAttachmentFilePreview', () => ({
  MobileChatAttachmentRoute: () => null
}))
vi.mock('../drafts/document-edit-draft-rows', () => ({
  dropDocumentEditDraft: vi.fn()
}))
vi.mock('./preview/MobileFilePreviewEditDraft', () => ({
  filePreviewEditDraftKey: () => null,
  MobileFilePreviewEditDraft: (props: { editable: boolean }) => {
    capturedEditDraftEditables.push(props.editable)
    return createElement('EditDraftProbe', { editable: props.editable })
  }
}))
vi.mock('./preview/MobileFilePreviewConflictBar', () => ({
  MobileFilePreviewConflictBar: () => null
}))
vi.mock('../components/feedback/TransientToast', () => ({
  TransientToast: () => null,
  useTransientToast: () => ({ message: null, showToast: vi.fn() })
}))
vi.mock('./preview/MobileFilePreviewBody', () => ({
  MobileFilePreviewBody: (props: {
    editable: boolean
    onTerminalArtifactSourceRefreshed?: (source: unknown) => void
  }) => {
    capturedBodyProps.push(props)
    return createElement('PreviewBodyProbe', { editable: props.editable })
  }
}))

let renderer: ReactTestRenderer | null = null

afterEach(() => {
  capturedBodyProps.length = 0
  activeClient = null
  if (renderer) {
    act(() => renderer!.unmount())
    renderer = null
  }
})

async function flushAsync(): Promise<void> {
  for (let i = 0; i < 8; i += 1) {
    await Promise.resolve()
  }
}

describe('readOnly terminal artifact end-to-end preservation', () => {
  it('preserves readOnly across tap -> route -> source -> MobileFilePreviewScreen and grant refresh without edit/save or write RPCs', async () => {
    const rpcCalls: Array<{ method: string; params: unknown }> = []
    let pushedHref: MobileFilePreviewHref | null = null

    const client: UnvalidatedRpcRequestPort = {
      sendRequest: async (method: string, params?: unknown): Promise<RpcResponse> => {
        rpcCalls.push({ method, params })
        if (method === 'files.resolveTerminalPath') {
          const resolveCount = rpcCalls.filter(
            (call) => call.method === 'files.resolveTerminalPath'
          ).length
          if (resolveCount === 1) {
            return {
              id: 'res-1',
              ok: true,
              result: {
                worktree: 'wt-1',
                relativePath: null,
                absolutePath: '/tmp/outside-notes.txt',
                exists: true,
                isDirectory: false,
                openTarget: {
                  kind: 'absolute-file',
                  provider: 'local',
                  absolutePath: '/tmp/outside-notes.txt',
                  grantId: 'grant-stale',
                  readOnly: true
                }
              }
            }
          }
          // Host refresh omits readOnly (or sends false); client must NEVER escalate read-only to writable.
          return {
            id: 'res-2',
            ok: true,
            result: {
              worktree: 'wt-1',
              relativePath: null,
              absolutePath: '/tmp/outside-notes.txt',
              exists: true,
              isDirectory: false,
              openTarget: {
                kind: 'absolute-file',
                provider: 'local',
                absolutePath: '/tmp/outside-notes.txt',
                grantId: 'grant-refreshed',
                readOnly: false
              }
            }
          }
        }
        if (method === 'files.readTerminalArtifact') {
          if (readGrantIdParam(params) === 'grant-stale') {
            return {
              id: 'read-1',
              ok: false,
              error: {
                code: 'terminal_file_grant_expired',
                message: 'Terminal artifact grant expired'
              }
            }
          }
          return {
            id: 'read-2',
            ok: true,
            result: {
              content: 'hello outside root\n',
              truncated: false,
              byteLength: 19
            }
          }
        }
        throw new Error(`Unexpected RPC method: ${method}`)
      }
    }

    openMobileFileTap({
      client,
      hostId: 'host-1',
      worktreeId: 'wt-1',
      terminalHandle: 'term-1',
      candidates: [{ pathText: '/tmp/outside-notes.txt', line: null, column: null }],
      pushPreviewRoute: (href) => {
        pushedHref = href
      },
      openBrowser: vi.fn(),
      triggerOpenFeedback: vi.fn(),
      fetchSessionTabs: async () => {},
      getSessionTabs: () => [],
      getActiveSessionTabId: () => 'tab-1',
      getActivationState: (activated) => ({
        activated,
        activationSeq: 1,
        latestActivationSeq: 1,
        sourceTerminalHandle: 'term-1',
        activeTerminalHandle: 'term-1',
        sourceSessionTabId: 'tab-1',
        activeSessionTabId: 'tab-1',
        activeTabType: 'terminal',
        sourceNavigationGeneration: 0,
        activeNavigationGeneration: 0,
        sourceAuthorityCurrent: true
      }),
      switchSessionTab: vi.fn(),
      scheduleDelayedAction: vi.fn()
    })
    await flushAsync()

    expect(pushedHref).not.toBeNull()
    const shellParams = mobileFilePreviewShellParams(pushedHref!.params)
    expect(shellParams.readOnly).toBe('1')
    expect(shellParams.nativeChatTab).toBeUndefined()
    expect(shellParams.nativeChatSession).toBeUndefined()

    const rawRouteParams = {
      hostId: 'host-1',
      worktreeId: 'wt-1',
      ...shellParams
    }
    const routeFirstRender = normalizeMobileFilePreviewRouteParams(rawRouteParams, translate)
    expect(routeFirstRender.ok).toBe(true)
    if (!routeFirstRender.ok) {
      throw new Error('Expected valid normalized preview route')
    }
    expect(previewSourceFromRoute(routeFirstRender.params)).toEqual({
      source: 'terminalArtifact',
      worktreeId: 'wt-1',
      absolutePath: '/tmp/outside-notes.txt',
      grantId: 'grant-stale',
      terminalHandle: 'term-1',
      pathText: '/tmp/outside-notes.txt',
      readOnly: true
    })

    activeClient = client
    await act(async () => {
      renderer = create(createElement(MobileFilePreviewScreen, { route: routeFirstRender }))
      await flushAsync()
    })

    // Re-render with a fresh route object for the same semantic route; must NOT clobber refreshed grantId or readOnly.
    const routeSecondRender = normalizeMobileFilePreviewRouteParams(rawRouteParams, translate)
    expect(routeSecondRender).not.toBe(routeFirstRender)
    capturedMoreSources.length = 0
    capturedEditDraftEditables.length = 0
    await act(async () => {
      renderer!.update(createElement(MobileFilePreviewScreen, { route: routeSecondRender }))
      await flushAsync()
    })

    expect(capturedMoreSources).toHaveLength(1)
    const activeSource = capturedMoreSources[0]
    if (!activeSource || activeSource.source !== 'terminalArtifact') {
      throw new Error('Expected terminalArtifact preview source')
    }
    expect(activeSource).toMatchObject({
      source: 'terminalArtifact',
      grantId: 'grant-refreshed',
      readOnly: true
    })

    // No Edit (Pencil) or Save buttons rendered, and body/draft remain non-editable.
    const actionLabels = renderer!.root
      .findAll(() => true)
      .flatMap((node) =>
        typeof node.props.accessibilityLabel === 'string' ? [node.props.accessibilityLabel] : []
      )
    expect(actionLabels).not.toContain('Edit file')
    expect(actionLabels).not.toContain('Save terminal artifact')
    expect(actionLabels).not.toContain('Save file')
    expect(capturedBodyProps.at(-1)?.editable).toBe(false)
    expect(capturedEditDraftEditables.at(-1)).toBe(false)

    // Direct save guard also blocks write RPCs after refresh.
    const saveAttempt = await saveMobileTerminalArtifactPreview(
      client,
      activeSource,
      'tampered content'
    )
    expect(saveAttempt).toMatchObject({ status: 'error' })
    expect(rpcCalls.filter((call) => call.method === 'files.writeTerminalArtifact')).toHaveLength(0)
  })

  it('keeps grant-refreshed readOnly=true when an initially writable route refreshes into readOnly and re-renders', async () => {
    const rpcCalls: Array<{ method: string; params: unknown }> = []
    const client: UnvalidatedRpcRequestPort = {
      sendRequest: async (method: string, params?: unknown): Promise<RpcResponse> => {
        rpcCalls.push({ method, params })
        if (method === 'files.readTerminalArtifact') {
          if (readGrantIdParam(params) === 'grant-initial') {
            return {
              id: 'r-1',
              ok: false,
              error: {
                code: 'terminal_file_grant_expired',
                message: 'Terminal artifact grant expired'
              }
            }
          }
          return {
            id: 'r-2',
            ok: true,
            result: { content: '# Heading\n', truncated: false, byteLength: 10 }
          }
        }
        if (method === 'files.resolveTerminalPath') {
          return {
            id: 'res-ro',
            ok: true,
            result: {
              worktree: 'wt-1',
              relativePath: null,
              absolutePath: '/tmp/doc.md',
              exists: true,
              isDirectory: false,
              openTarget: {
                kind: 'absolute-file',
                provider: 'local',
                absolutePath: '/tmp/doc.md',
                grantId: 'grant-now-ro',
                readOnly: true
              }
            }
          }
        }
        throw new Error(`Unexpected RPC: ${method}`)
      }
    }

    const rawParams = {
      hostId: 'host-1',
      worktreeId: 'wt-1',
      source: 'terminalArtifact',
      absolutePath: '/tmp/doc.md',
      grantId: 'grant-initial',
      terminal: 'term-1'
    }
    activeClient = client
    await act(async () => {
      renderer = create(
        createElement(MobileFilePreviewScreen, {
          route: normalizeMobileFilePreviewRouteParams(rawParams, translate)
        })
      )
      await flushAsync()
    })

    // Fresh route object re-render must not clobber grant-now-ro or readOnly: true back to grant-initial.
    capturedMoreSources.length = 0
    await act(async () => {
      renderer!.update(
        createElement(MobileFilePreviewScreen, {
          route: normalizeMobileFilePreviewRouteParams(rawParams, translate)
        })
      )
      await flushAsync()
    })

    expect(capturedMoreSources.at(-1)).toMatchObject({
      grantId: 'grant-now-ro',
      readOnly: true
    })
    const actionLabels = renderer!.root
      .findAll(() => true)
      .flatMap((node) =>
        typeof node.props.accessibilityLabel === 'string' ? [node.props.accessibilityLabel] : []
      )
    expect(actionLabels).not.toContain('Edit file')
    expect(actionLabels).not.toContain('Save terminal artifact')
    expect(rpcCalls.filter((call) => call.method === 'files.writeTerminalArtifact')).toHaveLength(0)
  })

  it('rejects grant refresh when raw openTarget.readOnly is a malformed non-boolean', async () => {
    for (const badReadOnly of ['1', 1, {}, null]) {
      const refreshed = await refreshTerminalArtifactSourceAfterGrantFailure(
        {
          sendRequest: async () => ({
            id: 'res-bad',
            ok: true,
            result: {
              exists: true,
              isDirectory: false,
              openTarget: {
                kind: 'absolute-file',
                absolutePath: '/tmp/ro.txt',
                grantId: 'grant-2',
                readOnly: badReadOnly
              }
            }
          })
        },
        {
          source: 'terminalArtifact',
          worktreeId: 'wt-1',
          absolutePath: '/tmp/ro.txt',
          grantId: 'grant-1',
          readOnly: true
        },
        { code: 'terminal_file_grant_expired', message: 'Terminal artifact grant expired' }
      )
      expect(refreshed).toBeNull()
    }
  })
})

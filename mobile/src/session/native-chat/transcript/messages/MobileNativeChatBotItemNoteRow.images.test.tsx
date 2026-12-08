import { createElement } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BotItemNoteView } from '../../../../../../src/shared/bots/bot-item-note'
import {
  MobileNativeChatRowOverlaysContext,
  type MobileNativeChatRowOverlays
} from '../message-actions/mobile-native-chat-row-overlays'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import { MobileBotItemCommentAttachments } from '../../../../bots/items/MobileBotItemCommentAttachments'
import {
  createMobileNativeChatRowVisibilityStore,
  MobileNativeChatRowVisibilityContext
} from '../viewport/mobile-native-chat-row-visibility'
import { MobileNativeChatBotItemNoteRow } from './MobileNativeChatBotItemNoteRow'

// react-native-css can't load under Node; the className primitives draw as plain host elements.
vi.mock('../../../../ui/primitives', async () => {
  const { createElement } = await import('react')
  const host =
    (name: string) =>
    ({ children, ...props }: { children?: unknown }) =>
      createElement(
        name,
        props,
        typeof children === 'function' ? children({ pressed: false }) : children
      )
  return {
    View: host('View'),
    Text: host('Text'),
    Pressable: host('Pressable'),
    ScrollView: host('ScrollView'),
    Image: host('Image'),
    TextInput: host('TextInput'),
    ActivityIndicator: host('ActivityIndicator'),
    MotionSurface: host('View'),
    styled: (component: unknown) => component,
    cn: (...parts: unknown[]) => parts.filter(Boolean).join(' ')
  }
})

vi.mock('react-native', () => ({
  AccessibilityInfo: {
    isReduceMotionEnabled: () => Promise.resolve(false),
    addEventListener: () => ({ remove: () => {} })
  },
  Image: 'Image',
  // Image tiles draw their pressed look from a function child.
  Pressable: ({ children, ...props }: { children?: unknown }) =>
    createElement(
      'Pressable',
      props,
      typeof children === 'function' ? children({ pressed: false }) : children
    ),
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Text: 'Text',
  View: 'View',
  Platform: { OS: 'ios', select: (options: Record<string, unknown>) => options.ios }
}))
vi.mock('../../../../components/motion/css-transition', () => ({
  MotionView: 'MotionView',
  cssTransition: () => ({})
}))
vi.mock('lucide-react-native', () => ({
  CircleCheck: 'CircleCheck',
  CircleSlash: 'CircleSlash',
  ListTodo: 'ListTodo',
  MessageSquare: 'MessageSquare'
}))
vi.mock('react-native-svg', () => ({
  default: 'Svg',
  Circle: 'Circle',
  Path: 'Path'
}))
vi.mock('../../../../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string) => fallback
}))
vi.mock('../message-content/MobileNativeChatProse', () => ({
  Prose: ({ text }: { text: string }) => createElement('Prose', { text })
}))
vi.mock('../../../../files/media/presentation/MobileImageViewer', () => ({
  MobileImageViewer: 'MobileImageViewer'
}))
vi.mock('../../visual/MobileImageViewerActions', () => ({
  MobileImageViewerActions: 'MobileImageViewerActions'
}))

const STORE_IMAGE_1 =
  '/host/Library/Application Support/Orca/agent-session-attachments/11111111-2222-3333-4444-555555555555/shot.png'
const STORE_IMAGE_2 =
  '/host/Library/Application Support/Orca/agent-session-attachments/66666666-7777-8888-9999-aaaaaaaaaaaa/detail.png'
const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='

let renderer: ReactTestRenderer | null = null

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
})

function stubClient(
  responses: Record<string, { content: string; mimeType: string } | { error: string }>
): { client: RpcClient; calls: { method: string; params: unknown }[] } {
  const calls: { method: string; params: unknown }[] = []
  let nextId = 1
  const sendRequest = vi.fn(async (method: string, params?: unknown) => {
    calls.push({ method, params })
    const id = `req-${nextId++}`
    const path =
      typeof params === 'object' &&
      params !== null &&
      'path' in params &&
      typeof params.path === 'string'
        ? params.path
        : ''
    const reply = responses[path]
    if (!reply) {
      return { id, ok: false as const, error: { code: 'not_found', message: 'not_found' } }
    }
    if ('error' in reply) {
      return { id, ok: false as const, error: { code: reply.error, message: reply.error } }
    }
    return {
      id,
      ok: true as const,
      result: {
        isImage: true,
        isBinary: true,
        mimeType: reply.mimeType,
        content: reply.content
      }
    }
  })
  const client: RpcClient = {
    sendRequest,
    subscribe: () => () => {},
    updateTerminalSubscriptionViewport: () => {},
    getState: () => 'connected',
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => null,
    onStateChange: () => () => {},
    notifyForeground: () => {},
    close: () => {}
  }
  return { client, calls }
}

function overlaysWith(client: RpcClient | null): MobileNativeChatRowOverlays {
  return {
    openImage: () => {},
    openActions: () => {},
    openRewind: () => {},
    ...(client ? { imageSource: { client, worktreeId: 'folder:bot-home' } } : {})
  }
}

function commentNote(
  text: string,
  images?: { path: string; name: string; bytes: number }[]
): BotItemNoteView {
  return {
    noteId: 'note-1',
    by: 'owner',
    entries: [
      {
        uid: 'item-1',
        number: 1,
        title: 'Fix login screen',
        status: 'needs_you',
        event: 'commented',
        text,
        ...(images ? { images } : {})
      }
    ]
  }
}

function nodesByTag(root: ReactTestInstance, tag: string): ReactTestInstance[] {
  return root.findAll((node) => String(node.type) === tag)
}

async function renderAndLayout(note: BotItemNoteView, client: RpcClient | null) {
  const overlays = overlaysWith(client)
  await act(async () => {
    renderer = create(
      <MobileNativeChatRowOverlaysContext.Provider value={overlays}>
        <MobileNativeChatBotItemNoteRow note={note} rowId="row-1" fontScale={1} />
      </MobileNativeChatRowOverlaysContext.Provider>
    )
  })
  const layoutViews = nodesByTag(renderer!.root, 'View').filter(
    (node) => typeof node.props.onLayout === 'function'
  )
  await act(async () => {
    for (const view of layoutViews) {
      view.props.onLayout({ nativeEvent: { layout: { width: 300, height: 0, x: 0, y: 0 } } })
    }
  })
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

function textValues(root: ReactTestInstance): string[] {
  return nodesByTag(root, 'Text').map((node) =>
    node.children
      .map((child) => (typeof child === 'string' || typeof child === 'number' ? String(child) : ''))
      .join('')
  )
}

describe('MobileNativeChatBotItemNoteRow comment images', () => {
  it('renders an image-only item comment from the host without empty prose or filename captions', async () => {
    const { client, calls } = stubClient({
      [STORE_IMAGE_1]: { content: PNG_BASE64, mimeType: 'image/png' }
    })
    await renderAndLayout(
      commentNote('[Image #1]', [{ path: STORE_IMAGE_1, name: 'shot.png', bytes: 120 }]),
      client
    )

    expect(calls).toEqual([
      { method: 'agentSessionAttachment.read', params: { path: STORE_IMAGE_1 } }
    ])
    const images = nodesByTag(renderer!.root, 'Image')
    expect(images).toHaveLength(1)
    expect(images[0]!.props.source).toEqual({ uri: `data:image/png;base64,${PNG_BASE64}` })
    expect(nodesByTag(renderer!.root, 'Prose')).toHaveLength(0)
    expect(textValues(renderer!.root)).not.toContain('shot.png')
  })

  it('strips image markers from prose, renders multiple images, and opens the stepped viewer on press', async () => {
    const { client } = stubClient({
      [STORE_IMAGE_1]: { content: PNG_BASE64, mimeType: 'image/png' },
      [STORE_IMAGE_2]: { content: PNG_BASE64, mimeType: 'image/jpeg' }
    })
    await renderAndLayout(
      commentNote('[Image #1] [Image #2] Compare these two', [
        { path: STORE_IMAGE_1, name: 'shot.png', bytes: 120 },
        { path: STORE_IMAGE_2, name: 'detail.png', bytes: 240 }
      ]),
      client
    )

    const prose = nodesByTag(renderer!.root, 'Prose')
    expect(prose).toHaveLength(1)
    expect(prose[0]!.props.text).toBe('Compare these two')

    const buttons = nodesByTag(renderer!.root, 'Pressable').filter(
      (node) => node.props.accessibilityRole === 'imagebutton'
    )
    expect(buttons).toHaveLength(2)

    await act(async () => {
      buttons[0]!.props.onPress()
    })
    const viewer = nodesByTag(renderer!.root, 'MobileImageViewer')[0]!
    expect(viewer.props.uri).toBe(`data:image/png;base64,${PNG_BASE64}`)
    expect(viewer.props.onPrevious).toBeNull()
    expect(typeof viewer.props.onNext).toBe('function')

    await act(async () => {
      viewer.props.onNext()
    })
    const nextViewer = nodesByTag(renderer!.root, 'MobileImageViewer')[0]!
    expect(nextViewer.props.uri).toBe(`data:image/jpeg;base64,${PNG_BASE64}`)
    expect(typeof nextViewer.props.onPrevious).toBe('function')
    expect(nextViewer.props.onNext).toBeNull()
  })

  it('falls back to a labelled placeholder when an older host refuses the image read', async () => {
    const { client, calls } = stubClient({
      [STORE_IMAGE_1]: { error: 'method_not_found' }
    })
    await renderAndLayout(
      commentNote('[Image #1]', [{ path: STORE_IMAGE_1, name: 'shot.png', bytes: 120 }]),
      client
    )

    expect(calls).toEqual([
      { method: 'agentSessionAttachment.read', params: { path: STORE_IMAGE_1 } }
    ])
    expect(nodesByTag(renderer!.root, 'Image')).toHaveLength(0)
    expect(textValues(renderer!.root)).toContain('shot.png')
  })

  it('keeps filename captions in MobileBotItemCommentAttachments outside chat', async () => {
    const { client } = stubClient({
      [STORE_IMAGE_1]: { content: PNG_BASE64, mimeType: 'image/png' }
    })
    await act(async () => {
      renderer = create(
        <MobileBotItemCommentAttachments
          data={{
            text: '[Image #1]',
            images: [{ path: STORE_IMAGE_1, name: 'shot.png', bytes: 120 }]
          }}
          client={client}
        />
      )
    })
    const layoutViews = nodesByTag(renderer!.root, 'View').filter(
      (node) => typeof node.props.onLayout === 'function'
    )
    await act(async () => {
      for (const view of layoutViews) {
        view.props.onLayout({ nativeEvent: { layout: { width: 300, height: 0, x: 0, y: 0 } } })
      }
    })
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(nodesByTag(renderer!.root, 'Image')).toHaveLength(1)
    expect(textValues(renderer!.root)).toContain('shot.png')
  })

  it('recovers and reads images after client swaps from null or while a prior read is in flight', async () => {
    const pendingResolvers: (() => void)[] = []
    const slowClient: RpcClient = {
      sendRequest: vi.fn<RpcClient['sendRequest']>(
        () =>
          new Promise<Awaited<ReturnType<RpcClient['sendRequest']>>>((resolve) => {
            pendingResolvers.push(() =>
              resolve({
                id: 'req-slow',
                ok: true as const,
                result: {
                  isImage: true,
                  isBinary: true,
                  mimeType: 'image/png',
                  content: PNG_BASE64
                }
              })
            )
          })
      ),
      subscribe: () => () => {},
      updateTerminalSubscriptionViewport: () => {},
      getState: () => 'connected',
      getReconnectAttempt: () => 0,
      getLastConnectedAt: () => null,
      onStateChange: () => () => {},
      notifyForeground: () => {},
      close: () => {}
    }
    const { client: freshClient, calls: freshCalls } = stubClient({
      [STORE_IMAGE_1]: { content: PNG_BASE64, mimeType: 'image/png' }
    })
    const data = {
      text: '[Image #1]',
      images: [{ path: STORE_IMAGE_1, name: 'shot.png', bytes: 120 }]
    }

    await act(async () => {
      renderer = create(<MobileBotItemCommentAttachments data={data} client={null} />)
    })
    const layoutViews = nodesByTag(renderer!.root, 'View').filter(
      (node) => typeof node.props.onLayout === 'function'
    )
    await act(async () => {
      for (const view of layoutViews) {
        view.props.onLayout({ nativeEvent: { layout: { width: 300, height: 0, x: 0, y: 0 } } })
      }
    })

    // Swap null -> slowClient (starts read), then slowClient -> freshClient while still in flight.
    await act(async () => {
      renderer!.update(<MobileBotItemCommentAttachments data={data} client={slowClient} />)
    })
    expect(slowClient.sendRequest).toHaveBeenCalledTimes(1)

    await act(async () => {
      renderer!.update(<MobileBotItemCommentAttachments data={data} client={freshClient} />)
    })
    await act(async () => {
      for (const resolve of pendingResolvers) {
        resolve()
      }
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(freshCalls).toEqual([
      { method: 'agentSessionAttachment.read', params: { path: STORE_IMAGE_1 } }
    ])
    const images = nodesByTag(renderer!.root, 'Image')
    expect(images).toHaveLength(1)
    expect(images[0]!.props.source).toEqual({ uri: `data:image/png;base64,${PNG_BASE64}` })
  })

  it('skips offscreen reads in MobileNativeChatBotItemNoteRow and drops retained URIs when scrolled offscreen', async () => {
    const { client, calls } = stubClient({
      [STORE_IMAGE_1]: { content: PNG_BASE64, mimeType: 'image/png' }
    })
    const visibility = createMobileNativeChatRowVisibilityStore()
    const overlays = overlaysWith(client)
    const note = commentNote('[Image #1]', [{ path: STORE_IMAGE_1, name: 'shot.png', bytes: 120 }])

    await act(async () => {
      renderer = create(
        <MobileNativeChatRowVisibilityContext.Provider value={visibility}>
          <MobileNativeChatRowOverlaysContext.Provider value={overlays}>
            <MobileNativeChatBotItemNoteRow note={note} rowId="row-1" fontScale={1} />
          </MobileNativeChatRowOverlaysContext.Provider>
        </MobileNativeChatRowVisibilityContext.Provider>
      )
    })
    const layoutViews = nodesByTag(renderer!.root, 'View').filter(
      (node) => typeof node.props.onLayout === 'function'
    )
    await act(async () => {
      for (const view of layoutViews) {
        view.props.onLayout({ nativeEvent: { layout: { width: 300, height: 0, x: 0, y: 0 } } })
      }
      await Promise.resolve()
      await Promise.resolve()
    })

    // Mounted and laid out offscreen: must not download full-size images yet.
    expect(calls).toEqual([])
    expect(nodesByTag(renderer!.root, 'Image')).toHaveLength(0)

    // Scroll onscreen: downloads and renders the image.
    await act(async () => {
      visibility.setVisible(new Set(['row-1']))
    })
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(calls).toEqual([
      { method: 'agentSessionAttachment.read', params: { path: STORE_IMAGE_1 } }
    ])
    expect(nodesByTag(renderer!.root, 'Image')).toHaveLength(1)

    // Scroll offscreen while still mounted: releases rendered Image / retained URI.
    await act(async () => {
      visibility.setVisible(new Set())
    })
    expect(nodesByTag(renderer!.root, 'Image')).toHaveLength(0)

    // Scroll back onscreen: restores cleanly without redundant host download (served from LRU).
    await act(async () => {
      visibility.setVisible(new Set(['row-1']))
    })
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(nodesByTag(renderer!.root, 'Image')).toHaveLength(1)
    expect(calls).toHaveLength(1)
  })
})

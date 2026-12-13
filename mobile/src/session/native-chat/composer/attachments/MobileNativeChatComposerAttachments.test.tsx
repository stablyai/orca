import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ConnectionState } from '../../../../transport/connection/connection-state'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import {
  MobileNativeChatRowOverlaysContext,
  type MobileNativeChatRowOverlays,
  type MobileNativeChatViewedImage
} from '../../transcript/message-actions/mobile-native-chat-row-overlays'
import type * as MobileNativeChatImagePreviewModule from '../../visual/mobile-native-chat-image-preview'
import type { MobileNativeChatImageSource } from '../../visual/mobile-native-chat-image-preview'
import type { PendingNativeChatImage } from './mobile-native-chat-image-attachment'
import { MobileNativeChatComposerAttachments } from './MobileNativeChatComposerAttachments'

const retrying = vi.hoisted(() => vi.fn(() => false))
vi.mock('./mobile-native-chat-image-retry-cache', () => ({ useImageRetrying: retrying }))

const readHostChatImageMock = vi.hoisted(() =>
  vi.fn<
    (
      source: MobileNativeChatImageSource,
      path: string,
      signal: AbortSignal
    ) => Promise<string | null>
  >()
)

vi.mock('../../visual/mobile-native-chat-image-preview', async (importOriginal) => {
  const actual = await importOriginal<typeof MobileNativeChatImagePreviewModule>()
  return {
    ...actual,
    readHostChatImage: readHostChatImageMock
  }
})

vi.mock('react-native', () => ({
  ActivityIndicator: 'ActivityIndicator',
  Image: 'Image',
  Platform: { OS: 'ios', select: (options: Record<string, unknown>) => options.ios },
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  StyleSheet: {
    absoluteFill: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 },
    create: (styles: unknown) => styles,
    hairlineWidth: 1
  },
  Text: 'Text',
  View: 'View'
}))
vi.mock('lucide-react-native', () => ({
  RotateCw: 'RotateCw',
  ImageOff: 'ImageOff',
  FileText: 'FileText',
  Image: 'ImageIcon',
  X: 'X'
}))
vi.mock('../../../../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string) => fallback,
  useMobileUiLocale: () => 'en'
}))
vi.mock('../../../../files/media/presentation/MobileImageViewer', () => ({
  MobileImageViewer: 'MobileImageViewer'
}))
vi.mock('../../visual/MobileImageViewerActions', () => ({
  MobileImageViewerActions: 'MobileImageViewerActions'
}))

const DATA_URI_A =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='
const DATA_URI_B =
  'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRof'

let renderer: ReactTestRenderer | null = null

beforeEach(() => {
  readHostChatImageMock.mockReset()
})

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
})

function mockRpcClient(): {
  client: RpcClient
  emitState: (state: ConnectionState) => void
  listenerCount: () => number
} {
  let state: ConnectionState = 'connected'
  const listeners = new Set<(next: ConnectionState) => void>()
  const client: RpcClient = {
    sendRequest: () => Promise.reject(new Error('unused')),
    subscribe: () => () => {},
    updateTerminalSubscriptionViewport: () => {},
    getState: () => state,
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => null,
    onStateChange: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    notifyForeground: () => {},
    close: () => {}
  }
  return {
    client,
    emitState: (next) => {
      state = next
      listeners.forEach((listener) => listener(next))
    },
    listenerCount: () => listeners.size
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

function flattenStyle(style: unknown): Record<string, unknown> {
  if (typeof style === 'function') {
    return flattenStyle(style({ pressed: false }))
  }
  if (Array.isArray(style)) {
    const merged: Record<string, unknown> = {}
    for (const entry of style) {
      Object.assign(merged, flattenStyle(entry))
    }
    return merged
  }
  if (style && typeof style === 'object') {
    return { ...style }
  }
  return {}
}

function nodesByTag(root: ReactTestInstance, tag: string): ReactTestInstance[] {
  return root.findAll((node) => String(node.type) === tag)
}

function overlaysWith(
  openImage: (image: MobileNativeChatViewedImage) => void,
  imageSource?: MobileNativeChatImageSource
): MobileNativeChatRowOverlays {
  return {
    openImage,
    openActions: () => {},
    openRewind: () => {},
    ...(imageSource ? { imageSource } : {})
  }
}

function findButtonByLabel(root: ReactTestInstance, label: string): ReactTestInstance {
  const match = nodesByTag(root, 'Pressable').find(
    (node) => node.props.accessibilityLabel === label
  )
  if (!match) {
    throw new Error(`Expected Pressable with accessibilityLabel="${label}"`)
  }
  return match
}

describe('MobileNativeChatComposerAttachments', () => {
  it('gives the thumbnail Pressable explicit non-zero dimensions so the image does not collapse to 0px', () => {
    const image: PendingNativeChatImage = {
      id: 'img-1',
      path: '/tmp/shot.png',
      previewUri: DATA_URI_A
    }
    act(() => {
      renderer = create(
        <MobileNativeChatComposerAttachments images={[image]} files={[]} onRemoveImage={vi.fn()} />
      )
    })

    const thumbButton = findButtonByLabel(renderer!.root, 'shot.png')
    const buttonStyle = flattenStyle(thumbButton.props.style)
    expect(typeof buttonStyle.width).toBe('number')
    expect(typeof buttonStyle.height).toBe('number')
    expect(Number(buttonStyle.width)).toBeGreaterThan(0)
    expect(Number(buttonStyle.height)).toBeGreaterThan(0)

    const img = nodesByTag(thumbButton, 'Image')[0]
    expect(img).toBeDefined()
    expect(img!.props.source).toEqual({ uri: DATA_URI_A })
    expect(thumbButton.props.accessibilityRole).toBe('button')
    expect(thumbButton.props.accessibilityHint).toBe('Opens the image full size')
  })

  it('opens the overlay image viewer on thumbnail tap without triggering remove, and vice versa', () => {
    const openImage = vi.fn<(image: MobileNativeChatViewedImage) => void>()
    const onRemoveImage = vi.fn<(id: string) => void>()
    const image: PendingNativeChatImage = {
      id: 'img-1',
      path: '/tmp/photo.png',
      previewUri: DATA_URI_A
    }
    const overlays = overlaysWith(openImage)
    act(() => {
      renderer = create(
        <MobileNativeChatRowOverlaysContext.Provider value={overlays}>
          <MobileNativeChatComposerAttachments
            images={[image]}
            files={[]}
            onRemoveImage={onRemoveImage}
          />
        </MobileNativeChatRowOverlaysContext.Provider>
      )
    })

    const thumbButton = findButtonByLabel(renderer!.root, 'photo.png')
    expect(thumbButton.props.disabled).toBeFalsy()
    act(() => {
      thumbButton.props.onPress()
    })
    expect(openImage).toHaveBeenCalledTimes(1)
    expect(openImage).toHaveBeenCalledWith({ uri: DATA_URI_A, label: 'photo.png' })
    expect(onRemoveImage).not.toHaveBeenCalled()
    expect(nodesByTag(renderer!.root, 'MobileImageViewer')).toHaveLength(0)

    const removeButton = findButtonByLabel(renderer!.root, 'Remove image')
    expect(removeButton.props.accessibilityRole).toBe('button')
    act(() => {
      removeButton.props.onPress()
    })
    expect(onRemoveImage).toHaveBeenCalledTimes(1)
    expect(onRemoveImage).toHaveBeenCalledWith('img-1')
    expect(openImage).toHaveBeenCalledTimes(1)
  })

  it('falls back to MobileImageViewer when rendered outside MobileNativeChatRowOverlaysHost and closes cleanly', () => {
    const onRemoveImage = vi.fn()
    const images: PendingNativeChatImage[] = [
      { id: 'img-1', path: '/tmp/first.png', previewUri: DATA_URI_A },
      { id: 'img-2', path: '/tmp/second.jpg', previewUri: DATA_URI_B }
    ]
    act(() => {
      renderer = create(
        <MobileNativeChatComposerAttachments
          images={images}
          files={[]}
          onRemoveImage={onRemoveImage}
          numbered
        />
      )
    })

    const secondThumb = findButtonByLabel(renderer!.root, 'second.jpg')
    expect(secondThumb.props.disabled).toBeFalsy()
    act(() => {
      secondThumb.props.onPress()
    })

    const viewers = nodesByTag(renderer!.root, 'MobileImageViewer')
    expect(viewers).toHaveLength(1)
    expect(viewers[0]!.props.uri).toBe(DATA_URI_B)
    expect(viewers[0]!.props.label).toBe('second.jpg')
    expect(onRemoveImage).not.toHaveBeenCalled()

    act(() => {
      viewers[0]!.props.onClose()
    })
    expect(nodesByTag(renderer!.root, 'MobileImageViewer')).toHaveLength(0)

    // Re-open, then remove that image: viewer closes and does not resurrect even if the ID is reused.
    act(() => {
      secondThumb.props.onPress()
    })
    expect(nodesByTag(renderer!.root, 'MobileImageViewer')).toHaveLength(1)

    act(() => {
      renderer!.update(
        <MobileNativeChatComposerAttachments
          images={[images[0]!]}
          files={[]}
          onRemoveImage={onRemoveImage}
          numbered
        />
      )
    })
    expect(nodesByTag(renderer!.root, 'MobileImageViewer')).toHaveLength(0)

    act(() => {
      renderer!.update(
        <MobileNativeChatComposerAttachments
          images={[images[0]!, { id: 'img-2', path: '/tmp/third.jpg', previewUri: DATA_URI_B }]}
          files={[]}
          onRemoveImage={onRemoveImage}
          numbered
        />
      )
    })
    expect(nodesByTag(renderer!.root, 'MobileImageViewer')).toHaveLength(0)
  })

  it('offers retry instead of uploading on a locally staged tile', () => {
    const retry = vi.fn()
    const chip = {
      id: 'a',
      path: '',
      previewUri: '',
      local: { cacheId: 'k', length: 4, padding: 0, mime: 'image/png' },
      retry
    }
    act(() => {
      renderer = create(<MobileNativeChatComposerAttachments images={[chip]} files={[]} />)
    })
    renderer!.root.findByProps({ accessibilityLabel: 'Retry' }).props.onPress()
    expect(retry).toHaveBeenCalledOnce()
    expect(renderer!.root.findAllByProps({ accessibilityLabel: 'Uploading image' })).toHaveLength(0)
    retrying.mockReturnValueOnce(true)
    act(() => renderer!.update(<MobileNativeChatComposerAttachments images={[chip]} files={[]} />))
    expect(renderer!.root.findByProps({ accessibilityLabel: 'Retry' }).props.disabled).toBe(true)
    expect(nodesByTag(renderer!.root, 'ActivityIndicator')).toHaveLength(1)
    const offline = { ...chip, retry: undefined }
    act(() =>
      renderer!.update(<MobileNativeChatComposerAttachments images={[offline]} files={[]} />)
    )
    expect(renderer!.root.findByProps({ accessibilityLabel: 'Retry' }).props.disabled).toBe(true)
    expect(nodesByTag(renderer!.root, 'ActivityIndicator')).toHaveLength(0)
  })

  it('keeps uploading and numbered overlays non-blocking and centers unrenderable image fallbacks', () => {
    const images: PendingNativeChatImage[] = [
      { id: 'img-uploading', path: '', previewUri: DATA_URI_A },
      { id: 'img-restored', path: '/host/restored.png', previewUri: '' }
    ]
    act(() => {
      renderer = create(<MobileNativeChatComposerAttachments images={images} files={[]} numbered />)
    })

    const uploadingOverlay = nodesByTag(renderer!.root, 'View').find(
      (node) => node.props.accessibilityLabel === 'Uploading image'
    )
    expect(uploadingOverlay?.props.pointerEvents).toBe('none')

    const numberBadge = nodesByTag(renderer!.root, 'Text').find(
      (node) => node.props.children === 1
    )?.parent
    expect(numberBadge?.props.pointerEvents).toBe('none')

    const restoredFallback = nodesByTag(renderer!.root, 'View').find(
      (node) => node.props.accessibilityLabel === 'restored.png'
    )
    const fallbackStyle = flattenStyle(restoredFallback?.props.style)
    expect(fallbackStyle.width).toBe(58)
    expect(fallbackStyle.height).toBe(58)
    expect(fallbackStyle.alignItems).toBe('center')
    expect(fallbackStyle.justifyContent).toBe('center')
  })

  it('restores thumbnails from the host via row-overlay context when a draft has no local previewUri', async () => {
    const { client } = mockRpcClient()
    const openImage = vi.fn<(image: MobileNativeChatViewedImage) => void>()
    const firstRead = deferred<string | null>()
    const secondRead = deferred<string | null>()
    readHostChatImageMock
      .mockReturnValueOnce(firstRead.promise)
      .mockReturnValueOnce(secondRead.promise)

    const images: PendingNativeChatImage[] = [
      { id: 'img-1', path: '/tmp/orca-pasted-1.png', previewUri: '' },
      { id: 'img-2', path: '/tmp/orca-pasted-2.jpg', previewUri: '/tmp/orca-pasted-2.jpg' }
    ]
    const overlays = overlaysWith(openImage, { client, worktreeId: 'wt-home' })

    act(() => {
      renderer = create(
        <MobileNativeChatRowOverlaysContext.Provider value={overlays}>
          <MobileNativeChatComposerAttachments images={images} files={[]} />
        </MobileNativeChatRowOverlaysContext.Provider>
      )
    })

    // While host reads are in flight, tiles stay quiet without flashing the fallback placeholder icon.
    expect(readHostChatImageMock).toHaveBeenCalledTimes(2)
    expect(nodesByTag(renderer!.root, 'ImageIcon')).toHaveLength(0)

    // Re-rendering with a fresh object literal for the same client/worktreeId does not restart reads.
    const nextOverlays = overlaysWith(openImage, { client, worktreeId: 'wt-home' })
    act(() => {
      renderer!.update(
        <MobileNativeChatRowOverlaysContext.Provider value={nextOverlays}>
          <MobileNativeChatComposerAttachments images={images} files={[]} />
        </MobileNativeChatRowOverlaysContext.Provider>
      )
    })
    expect(readHostChatImageMock).toHaveBeenCalledTimes(2)

    await act(async () => {
      firstRead.resolve(DATA_URI_A)
      secondRead.resolve(DATA_URI_B)
      await Promise.all([firstRead.promise, secondRead.promise])
    })

    const imgs = nodesByTag(renderer!.root, 'Image')
    expect(imgs).toHaveLength(2)
    expect(imgs[0]!.props.source).toEqual({ uri: DATA_URI_A })
    expect(imgs[1]!.props.source).toEqual({ uri: DATA_URI_B })

    const firstButton = findButtonByLabel(renderer!.root, 'orca-pasted-1.png')
    act(() => {
      firstButton.props.onPress()
    })
    expect(openImage).toHaveBeenCalledWith({ uri: DATA_URI_A, label: 'orca-pasted-1.png' })
  })

  it('restores thumbnails via explicit imageSource prop and opens MobileImageViewer with the resolved URI', async () => {
    const { client } = mockRpcClient()
    readHostChatImageMock.mockResolvedValueOnce(DATA_URI_A)
    const images: PendingNativeChatImage[] = [
      { id: 'img-group', path: '/host/attachments/u1/image.jpg', previewUri: '' }
    ]

    await act(async () => {
      renderer = create(
        <MobileNativeChatComposerAttachments
          images={images}
          files={[]}
          imageSource={{ client, worktreeId: '' }}
        />
      )
      await Promise.resolve()
    })

    const thumb = findButtonByLabel(renderer!.root, 'image.jpg')
    act(() => {
      thumb.props.onPress()
    })
    const viewers = nodesByTag(renderer!.root, 'MobileImageViewer')
    expect(viewers).toHaveLength(1)
    expect(viewers[0]!.props.uri).toBe(DATA_URI_A)
    expect(viewers[0]!.props.label).toBe('image.jpg')
  })

  it('recovers from a broken local previewUri via host read and falls back cleanly on host decode error', async () => {
    const { client, listenerCount } = mockRpcClient()
    readHostChatImageMock.mockResolvedValueOnce(DATA_URI_B)
    const image: PendingNativeChatImage = {
      id: 'img-stale-file',
      path: '/tmp/orca-pasted-stale.png',
      previewUri: 'file:///var/mobile/Caches/purged.png'
    }

    act(() => {
      renderer = create(
        <MobileNativeChatComposerAttachments
          images={[image]}
          files={[]}
          imageSource={{ client, worktreeId: 'wt-1' }}
        />
      )
    })

    // Valid local URI skips host read and registers no connection-state listener.
    expect(readHostChatImageMock).not.toHaveBeenCalled()
    expect(listenerCount()).toBe(0)
    const initialImg = nodesByTag(renderer!.root, 'Image')[0]!
    expect(initialImg.props.source).toEqual({ uri: image.previewUri })

    await act(async () => {
      initialImg.props.onError()
      await Promise.resolve()
    })

    expect(readHostChatImageMock).toHaveBeenCalledTimes(1)
    expect(listenerCount()).toBe(0)
    const recoveredImg = nodesByTag(renderer!.root, 'Image')[0]!
    expect(recoveredImg.props.source).toEqual({ uri: DATA_URI_B })

    // If the recovered host image itself fails to decode, show fallback icon without looping.
    act(() => {
      recoveredImg.props.onError()
    })
    expect(nodesByTag(renderer!.root, 'Image')).toHaveLength(0)
    expect(nodesByTag(renderer!.root, 'ImageIcon')).toHaveLength(1)
    expect(readHostChatImageMock).toHaveBeenCalledTimes(1)
    expect(listenerCount()).toBe(0)
  })

  it('retries once if the client reconnects while a failing host read is still pending', async () => {
    const { client, emitState, listenerCount } = mockRpcClient()
    const firstRead = deferred<string | null>()
    readHostChatImageMock.mockReturnValueOnce(firstRead.promise).mockResolvedValueOnce(DATA_URI_A)

    act(() => {
      renderer = create(
        <MobileNativeChatComposerAttachments
          images={[{ id: 'img-race', path: '/tmp/race.png', previewUri: '' }]}
          files={[]}
          imageSource={{ client, worktreeId: 'wt-1' }}
        />
      )
    })

    expect(readHostChatImageMock).toHaveBeenCalledTimes(1)
    expect(listenerCount()).toBe(1)

    // Reconnect happens before the failing first read settles.
    act(() => {
      emitState('connected')
    })

    await act(async () => {
      firstRead.resolve(null)
      await firstRead.promise
      await Promise.resolve()
    })

    expect(readHostChatImageMock).toHaveBeenCalledTimes(2)
    expect(listenerCount()).toBe(0)
    expect(nodesByTag(renderer!.root, 'Image')[0]!.props.source).toEqual({ uri: DATA_URI_A })
  })

  it('retries a failed host preview read once the client reconnects and aborts on chip removal', async () => {
    const { client, emitState, listenerCount } = mockRpcClient()
    const pendingAbort = deferred<string | null>()
    readHostChatImageMock.mockResolvedValueOnce(null).mockReturnValueOnce(pendingAbort.promise)

    const images: PendingNativeChatImage[] = [
      { id: 'img-offline', path: '/tmp/offline.png', previewUri: '' }
    ]

    await act(async () => {
      renderer = create(
        <MobileNativeChatComposerAttachments
          images={images}
          files={[]}
          imageSource={{ client, worktreeId: 'wt-1' }}
        />
      )
      await Promise.resolve()
    })

    expect(nodesByTag(renderer!.root, 'ImageIcon')).toHaveLength(1)
    expect(listenerCount()).toBe(1)

    act(() => {
      emitState('connected')
    })

    expect(readHostChatImageMock).toHaveBeenCalledTimes(2)
    expect(listenerCount()).toBe(1)
    const secondSignal = readHostChatImageMock.mock.calls[1]![2]
    expect(secondSignal.aborted).toBe(false)

    // Removing the chip aborts its in-flight read and unsubscribes immediately.
    act(() => {
      renderer!.update(
        <MobileNativeChatComposerAttachments
          images={[]}
          files={[]}
          imageSource={{ client, worktreeId: 'wt-1' }}
        />
      )
    })
    expect(secondSignal.aborted).toBe(true)
    expect(listenerCount()).toBe(0)
  })
})

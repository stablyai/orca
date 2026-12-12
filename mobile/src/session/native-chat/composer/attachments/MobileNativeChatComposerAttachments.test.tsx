import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  MobileNativeChatRowOverlaysContext,
  type MobileNativeChatRowOverlays,
  type MobileNativeChatViewedImage
} from '../../transcript/message-actions/mobile-native-chat-row-overlays'
import type { PendingNativeChatImage } from './mobile-native-chat-image-attachment'
import { MobileNativeChatComposerAttachments } from './MobileNativeChatComposerAttachments'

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
  Clock: 'Clock',
  FileText: 'FileText',
  Image: 'ImageIcon',
  ImageOff: 'ImageOff',
  RotateCw: 'RotateCw',
  X: 'X'
}))
vi.mock('../../visual/MobileCachedImageViewer', () => ({
  MobileCachedImageViewer: 'MobileImageViewer'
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

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
})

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
  openImage: (image: MobileNativeChatViewedImage) => void
): MobileNativeChatRowOverlays {
  return { openImage, openActions: () => {}, openRewind: () => {} }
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

  it('keeps uploading and numbered overlays non-blocking and centers unrenderable image fallbacks', () => {
    const images: PendingNativeChatImage[] = [
      { id: 'img-uploading', path: '', previewUri: DATA_URI_A },
      { id: 'img-restored', path: '/host/restored.png', previewUri: '' }
    ]
    act(() => {
      renderer = create(<MobileNativeChatComposerAttachments images={images} files={[]} numbered />)
    })

    expect(findButtonByLabel(renderer!.root, 'Uploading image')).toBeDefined()
    const uploadingOverlay = nodesByTag(renderer!.root, 'ActivityIndicator')[0]?.parent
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

  it('draws each upload state, retries a failed chip on tap and explains an expired one', () => {
    const onRetryImage = vi.fn()
    const onExpiredImage = vi.fn()
    const openImage = vi.fn()
    const images: PendingNativeChatImage[] = [
      { id: 'waiting', path: '', previewUri: DATA_URI_A, cacheId: 'c1', uploadState: 'waiting' },
      { id: 'failed', path: '', previewUri: DATA_URI_A, cacheId: 'c2', uploadState: 'failed' },
      { id: 'missing', path: '', previewUri: '', cacheId: 'c3', uploadState: 'missing' },
      { id: 'restored', path: '', previewUri: '', cacheId: 'c4', uploadState: 'waiting' }
    ]
    const overlays = overlaysWith(openImage)
    act(() => {
      renderer = create(
        <MobileNativeChatRowOverlaysContext.Provider value={overlays}>
          <MobileNativeChatComposerAttachments
            images={images}
            files={[]}
            onRetryImage={onRetryImage}
            onExpiredImage={onExpiredImage}
            numbered
          />
        </MobileNativeChatRowOverlaysContext.Provider>
      )
    })
    // Waiting: no scrim, a clock badge only.
    expect(nodesByTag(renderer!.root, 'Clock')).toHaveLength(2)
    expect(nodesByTag(renderer!.root, 'ActivityIndicator')).toHaveLength(0)
    expect(nodesByTag(renderer!.root, 'RotateCw')).toHaveLength(1)
    expect(nodesByTag(renderer!.root, 'ImageOff')).toHaveLength(1)

    act(() => findButtonByLabel(renderer!.root, 'Upload failed').props.onPress())
    expect(onRetryImage).toHaveBeenCalledWith('failed')
    // A numbered waiting chip still shows its clock beside the number.
    expect(
      nodesByTag(renderer!.root, 'Text').filter((node) => typeof node.props.children === 'number')
    ).toHaveLength(4)
    const expired = findButtonByLabel(renderer!.root, 'Image expired')
    expect(expired.props.disabled).toBe(false)
    act(() => expired.props.onPress())
    expect(onExpiredImage).toHaveBeenCalledWith('missing')
    expect(onRetryImage).toHaveBeenCalledTimes(1)

    // A thumbnail-less chip with a local copy still opens, reading the full image by its cacheId.
    const waiting = renderer!.root.findAll(
      (node) =>
        String(node.type) === 'Pressable' && node.props.accessibilityLabel === 'Waiting to upload'
    )
    act(() => waiting[1]!.props.onPress())
    expect(openImage).toHaveBeenCalledWith(expect.objectContaining({ cacheId: 'c4' }))
  })
})

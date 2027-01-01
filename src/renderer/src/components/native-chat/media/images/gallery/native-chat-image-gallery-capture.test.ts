// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import {
  NATIVE_CHAT_GALLERY_ITEM_ATTRIBUTE,
  NATIVE_CHAT_GALLERY_ROOT_ATTRIBUTE,
  type NativeChatGalleryRecord
} from './native-chat-image-gallery-context'
import { captureNativeChatGallery } from './native-chat-image-gallery-capture'

function item(root: Element): Element {
  const element = document.createElement('div')
  element.setAttribute(NATIVE_CHAT_GALLERY_ITEM_ATTRIBUTE, '')
  element.append(document.createElement('button'))
  root.append(element)
  return element
}

function imageRecord(
  messageId: string,
  kind: 'local' | 'url',
  annotate?: () => boolean
): NativeChatGalleryRecord {
  return {
    kind: 'image',
    messageId,
    near: true,
    ready: true,
    ...(annotate ? { annotate } : {}),
    image: {
      title: 'Image',
      source:
        kind === 'local'
          ? {
              kind: 'local',
              rawSrc: 'file:///a.png',
              filePath: '/a.png',
              runtimeContext: null,
              access: {} as never
            }
          : { kind: 'url', url: 'https://example.com/a.png' }
    }
  }
}

afterEach(() => {
  vi.restoreAllMocks()
})

it('hands Annotate to a gallery entry only for a local image that offers it', () => {
  vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList)
  const root = document.createElement('div')
  root.setAttribute(NATIVE_CHAT_GALLERY_ROOT_ATTRIBUTE, '')
  const local = item(root)
  const web = item(root)
  const annotate = (): boolean => true
  const records = new WeakMap<Element, NativeChatGalleryRecord>([
    [local, imageRecord('m1', 'local', annotate)],
    [web, imageRecord('m2', 'url', annotate)]
  ])
  const capture = captureNativeChatGallery(root, records, local)
  expect(capture?.entries.map((entry) => entry.annotate)).toEqual([annotate, undefined])
  expect(capture?.index).toBe(0)
})

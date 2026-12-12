import { describe, expect, it } from 'vitest'
import {
  fitSavedDrafts,
  parseSavedDrafts,
  savedDraftsValue
} from './mobile-native-chat-saved-drafts'
import {
  restoredImages,
  savedMobileNativeChatImages
} from '../delivery/mobile-native-chat-in-flight-sends'

const draft = (images: unknown[]) => ({
  chatDrafts: {
    tab: {
      text: 'hi',
      skills: [],
      images,
      files: [],
      inFlight: [
        {
          id: 'f1',
          kind: 'structured',
          text: 'sent',
          skills: [],
          images,
          files: [],
          sessionId: null,
          normalizedText: 'sent',
          baselineTailMessageId: null
        }
      ],
      queued: [{ text: 'later', skills: [], skillOrigin: null, images, files: [] }]
    }
  }
})

describe('saved draft images (vi)', () => {
  it('round-trips uploaded, cached-only and legacy images across draft, in-flight and queued rows', () => {
    const images = [
      { path: '/host/a.png', cacheId: 'cache-a' },
      { path: '', cacheId: 'cache-b' },
      { path: '/host/legacy.png' }
    ]
    const parsed = parseSavedDrafts(draft(images)).get('tab')!
    expect(parsed.images).toEqual(images)
    expect(parsed.inFlight[0]?.images).toEqual(images)
    expect(parsed.queued?.[0]?.images).toEqual(images)
    expect(parseSavedDrafts(savedDraftsValue(new Map([['tab', parsed]])))).toEqual(
      new Map([['tab', parsed]])
    )
  })

  it('drops images with neither a path nor a well-formed cache handle', () => {
    const parsed = parseSavedDrafts(
      draft([
        { path: '' },
        { path: '', cacheId: 'bad id!' },
        { path: '', cacheId: 'x'.repeat(129) }
      ])
    ).get('tab')!
    expect(parsed.images).toEqual([])
  })

  it('keeps cache handles when a draft is trimmed to fit', () => {
    const value = draft([{ path: '', cacheId: 'cache-b' }])
    const fitted = fitSavedDrafts(
      value,
      (v) => JSON.stringify(v),
      () => true
    )
    expect(parseSavedDrafts(JSON.parse(fitted)).get('tab')?.images).toEqual([
      { path: '', cacheId: 'cache-b' }
    ])
  })

  it('never persists a memory-only image that has no host path yet (C5)', () => {
    expect(
      savedMobileNativeChatImages([
        { id: '1', path: '', previewUri: '', cacheId: 'mem', durable: false },
        { id: '2', path: '/host/up.png', previewUri: '', cacheId: 'mem-up', durable: false },
        { id: '3', path: '', previewUri: '', cacheId: 'disk', durable: true },
        { id: '4', path: '', previewUri: '' }
      ])
    ).toEqual([{ path: '/host/up.png' }, { path: '', cacheId: 'disk' }])
  })

  it('restores a cached-only image as waiting and an uploaded one as uploaded', () => {
    expect(
      restoredImages([{ path: '', cacheId: 'disk' }, { path: '/host/a.png' }]).map(
        ({ id: _id, ...image }) => image
      )
    ).toEqual([
      { path: '', previewUri: '', cacheId: 'disk', uploadState: 'waiting' },
      { path: '/host/a.png', previewUri: '' }
    ])
  })
})

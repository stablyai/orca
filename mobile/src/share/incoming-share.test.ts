import { afterEach, describe, expect, it, vi } from 'vitest'
import type { IncomingSharePayload } from './incoming-share'

// Stand-in for expo-sharing's native singleton: it holds the last share intent until cleared.
type NativeIntent = {
  raw: IncomingSharePayload[]
  resolve: () => Promise<IncomingSharePayload[]>
}
const native = vi.hoisted(() => {
  const state: { intent: NativeIntent | null } = { intent: null }
  return state
})
vi.mock('expo-sharing', () => ({
  getSharedPayloads: () => native.intent?.raw ?? [],
  getResolvedSharedPayloadsAsync: () => native.intent?.resolve() ?? Promise.resolve([]),
  clearSharedPayloads: () => {
    native.intent = null
  }
}))
const platform = vi.hoisted(() => ({ OS: 'ios' }))
vi.mock('react-native', () => ({ Platform: platform }))
// A path-keyed stand-in disk: iOS share extensions leave files in the app group container.
const disk = vi.hoisted(() => new Set<string>())
vi.mock('expo-file-system', () => {
  const join = (...parts: (string | { uri: string })[]) =>
    parts.map((part) => (typeof part === 'string' ? part : part.uri)).join('/')
  class File {
    uri: string
    constructor(...parts: (string | { uri: string })[]) {
      this.uri = join(...parts)
    }
    get exists() {
      return disk.has(this.uri)
    }
    get name() {
      return this.uri.split('/').pop() ?? ''
    }
    move(target: File) {
      disk.delete(this.uri)
      disk.add(target.uri)
    }
  }
  class Directory extends File {
    create() {}
  }
  return { File, Directory, Paths: { cache: 'file:///app/Caches' } }
})

const {
  aimIncomingShare,
  incomingShareFor,
  normalizeIncomingShare,
  offerIncomingShare,
  takeIncomingShare
} = await import('./incoming-share')
const { receiveIncomingShare } = await import('./incoming-share-intake')
const { redirectSystemPath } = await import('../../app/+native-intent')

const chromeUrl: IncomingSharePayload = {
  value: 'https://arxiv.org/abs/2401.01234?v=2#sec',
  shareType: 'url',
  mimeType: 'text/plain'
}
const galleryPhoto: IncomingSharePayload = {
  value: 'content://media/external/images/media/42',
  shareType: 'image',
  mimeType: 'image/jpeg'
}
const galleryPhotoCopy: IncomingSharePayload = {
  ...galleryPhoto,
  contentUri: 'file:/data/user/0/com.stably.orca.mobile/cache/PXL_0042.jpg',
  contentSize: 2048,
  contentMimeType: 'image/jpeg',
  originalName: 'PXL_0042.jpg'
}

afterEach(() => {
  platform.OS = 'ios'
  disk.clear()
  native.intent = null
  takeIncomingShare()
})

describe('normalizeIncomingShare', () => {
  it('keeps shared URLs and text verbatim', () => {
    expect(
      normalizeIncomingShare([
        chromeUrl,
        { value: '  This result looks relevant to MyoGen\n', shareType: 'text' }
      ])
    ).toEqual({
      text: 'https://arxiv.org/abs/2401.01234?v=2#sec\n  This result looks relevant to MyoGen\n',
      files: []
    })
  })

  it('turns resolved streams into readable cache files', () => {
    expect(normalizeIncomingShare([galleryPhotoCopy])).toEqual({
      text: '',
      files: [
        {
          uri: 'file:///data/user/0/com.stably.orca.mobile/cache/PXL_0042.jpg',
          mimeType: 'image/jpeg',
          name: 'PXL_0042.jpg',
          size: 2048
        }
      ]
    })
  })

  // expo-sharing labels a text/* file stream shareType 'text', with its URI as the value.
  it('treats a shared Markdown file as a file, not as text', () => {
    const share = normalizeIncomingShare([
      {
        value: 'content://com.android.providers.downloads.documents/document/notes.md',
        shareType: 'text',
        mimeType: 'text/markdown'
      }
    ])
    expect(share?.text).toBe('')
    expect(share?.files.map((file) => [file.name, file.mimeType])).toEqual([
      ['notes.md', 'text/markdown']
    ])
  })

  it('has nothing to offer for blank text', () => {
    expect(normalizeIncomingShare([{ value: '  ', shareType: 'text' }])).toBeNull()
    expect(normalizeIncomingShare([])).toBeNull()
  })
})

describe('incoming share intake', () => {
  it('reads one share once, even when several triggers ask for it', async () => {
    // Resolving a URL fetches it and throws offline; a URL share must never need it.
    native.intent = {
      raw: [chromeUrl],
      resolve: () => Promise.reject(new Error('Failed to resolve shared data'))
    }

    expect(await Promise.all([receiveIncomingShare(), receiveIncomingShare()])).toEqual([
      true,
      false
    ])
    expect(await receiveIncomingShare()).toBe(false)
    expect(takeIncomingShare()).toEqual({ text: chromeUrl.value, files: [] })
    expect(takeIncomingShare()).toBeNull()
  })

  it('keeps the app-cache copy of a shared file, not the sender URI', async () => {
    native.intent = { raw: [galleryPhoto], resolve: async () => [galleryPhotoCopy] }

    expect(await receiveIncomingShare()).toBe(true)
    expect(takeIncomingShare()?.files.map((file) => file.uri)).toEqual([
      'file:///data/user/0/com.stably.orca.mobile/cache/PXL_0042.jpg'
    ])
    expect(native.intent).toBeNull()
  })

  it('reads a newer share that arrives while an earlier one is being copied, not clear it', async () => {
    native.intent = {
      raw: [galleryPhoto],
      resolve: async () => {
        native.intent = {
          raw: [chromeUrl],
          resolve: () => Promise.reject(new Error('Failed to resolve shared data'))
        }
        return [galleryPhotoCopy]
      }
    }

    expect(await receiveIncomingShare()).toBe(true)
    expect(takeIncomingShare()).toEqual({ text: chromeUrl.value, files: [] })
    expect(native.intent).toBeNull()
  })

  // expo-sharing's clearSharedPayloads may delete the app group files the composer reads later.
  it('moves an iOS shared file out of the app group before clearing the share', async () => {
    const appGroupPdf = 'file:///AppGroup/Library/Caches/expo-sharing/A1/paper.pdf'
    disk.add(appGroupPdf)
    native.intent = {
      raw: [{ value: appGroupPdf, shareType: 'file', mimeType: 'application/pdf' }],
      resolve: async () => [
        {
          value: appGroupPdf,
          shareType: 'file',
          mimeType: 'application/pdf',
          contentUri: appGroupPdf,
          contentSize: 4096,
          originalName: 'paper.pdf'
        }
      ]
    }

    expect(await receiveIncomingShare()).toBe(true)
    const [file] = takeIncomingShare()?.files ?? []
    expect(file?.uri).toMatch(/^file:\/\/\/app\/Caches\/incoming-share\/[^/]+\/paper\.pdf$/)
    expect(disk.has(file?.uri ?? '')).toBe(true)
    expect(disk.has(appGroupPdf)).toBe(false)
    expect(native.intent).toBeNull()
  })

  it('lets a newer share replace one nobody claimed', () => {
    offerIncomingShare({ text: 'first', files: [] })
    offerIncomingShare({ text: 'second', files: [] })
    expect(takeIncomingShare()?.text).toBe('second')
  })

  it('hands a share only to the chat opened for it, and a newer share to none yet', () => {
    const ronin = '/h/mac/session/bot%3Aronin'
    offerIncomingShare({ text: 'report', files: [] })
    expect(incomingShareFor(ronin)).toBeNull()
    aimIncomingShare('/h/mac/session/bot%3Akaze')
    aimIncomingShare(ronin)
    expect(incomingShareFor('/h/mac/session/bot%3Akaze')).toBeNull()
    expect(incomingShareFor(ronin)?.text).toBe('report')
    offerIncomingShare({ text: 'newer', files: [] })
    expect(incomingShareFor(ronin)).toBeNull()
  })
})

describe('redirectSystemPath', () => {
  it('keeps the share marker link off the router and passes other links through', () => {
    expect(redirectSystemPath({ path: 'orca://expo-sharing', initial: true })).toBeNull()
    expect(redirectSystemPath({ path: 'orca://pair?code=abc', initial: false })).toBe(
      'orca://pair?code=abc'
    )
  })
})

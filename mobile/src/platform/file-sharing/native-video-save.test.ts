import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { beforeEach, describe, expect, it, vi } from 'vitest'

type Phone = {
  platform: { OS: string; Version: number | string }
  photosAccess: 'undetermined' | 'granted' | 'denied'
  files: Set<string>
  folders: string[]
  // Each holds one native step open until the test lets it finish.
  copying: Promise<void> | null
  publishing: Promise<void> | null
  // Called once the gallery copy has begun.
  onPublishing: (() => void) | null
  published: [uri: string, mime: string][]
  shared: string[]
}

const phone = vi.hoisted((): Phone => ({
  platform: { OS: 'android', Version: 34 },
  photosAccess: 'undetermined',
  files: new Set(),
  folders: [],
  copying: null,
  publishing: null,
  onPublishing: null,
  published: [],
  shared: []
}))

// The bridge client the page side of a save talks through.
const page = vi.hoisted((): { client: BridgeRpcClient | null } => ({ client: null }))

vi.mock('react-native', () => ({
  Platform: phone.platform,
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) }
}))

vi.mock('expo-router', () => ({
  useFocusEffect: () => {},
  useNavigation: () => ({ isFocused: () => true })
}))

vi.mock('../../transport/connection/host-client-hooks', () => ({
  useHostClient: () => ({ client: null })
}))

vi.mock('../../transport/connection/client-context.web', () => ({
  usePageBridgeClient: () => page.client
}))

vi.mock('expo-image-picker', () => ({
  PermissionStatus: { DENIED: 'denied' },
  getMediaLibraryPermissionsAsync: async (writeOnly = false) => ({
    status: writeOnly ? phone.photosAccess : 'granted'
  })
}))

vi.mock('expo-file-system', () => {
  class File {
    readonly uri: string
    constructor(
      folder: { uri: string },
      readonly name: string
    ) {
      this.uri = `${folder.uri}/${name}`
    }
    get contentUri() {
      return this.uri
    }
    get exists() {
      return phone.files.has(this.uri)
    }
    create() {
      phone.files.add(this.uri)
    }
    open() {
      return { writeBytes: async () => {}, close: () => {} }
    }
    delete() {
      phone.files.delete(this.uri)
    }
    async copy(destination: File) {
      await phone.copying
      phone.files.add(destination.uri)
    }
  }
  return { File, Directory: class {}, Paths: { cache: { uri: 'cache:' } } }
})

vi.mock('../media-picking/native-media-device', () => ({
  // As the real one does, a fresh folder clears what the last one held.
  freshCacheFolder: (name: string) => {
    for (const uri of phone.files) {
      if (uri.startsWith(`${name}/`)) {
        phone.files.delete(uri)
      }
    }
    phone.folders.push(name)
    return { uri: `${name}/${phone.folders.length}` }
  },
  discardUnreturnedMediaFile: (file: { delete: () => void }) => file.delete()
}))

vi.mock('../../../modules/orca-mobile-web-shell/src/index', () => ({
  saveImageToPhotos: async (uri: string, mime: string) => {
    phone.published.push([uri, mime])
    phone.onPublishing?.()
    await phone.publishing
  },
  shareFile: async (uri: string) => {
    phone.shared.push(uri)
  }
}))

import { MOBILE_WEB_PAGE_ROUTES } from '../../../../config/scripts/build/mobile-web-app/mobile-web-page-routes.mjs'
import type { BridgeRpcClient } from '../../mobile-web-shell/bridge/client-state/bridge-rpc-client-contract'
import { readBridgeNativeVerbCall } from '../../mobile-web-shell/bridge/native-capabilities/bridge-native-verbs'
import { captureBridgeError } from '../../mobile-web-shell/bridge/protocol/bridge-error-capture'
import {
  createFakeBridgePortPair,
  disposeBridgePortPair
} from '../../mobile-web-shell/bridge/test-support/bridge-port-pair-test-harness'
import { BridgeHostDisposedError } from '../../mobile-web-shell/host-bridge/bridge-host-errors'
import { routeViewOf } from '../../mobile-web-shell/routing/page-route-policy'
import { clientFrame } from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { MOBILE_MEDIA_MAX_BYTES } from '../../files/media/mobile-file-media-download'
import { FileShareRefusedError, type FileSharer } from './file-sharer-contract'
import { useFileSharer } from './file-sharer.web'
import {
  createNativeFileSharer,
  createNativeVideoSaver,
  withSupportedVideoSave
} from './native-file-share'

const VERB = 'native.video.save'
const requests: string[] = []
const client: RpcClient = {
  sendRequest: async (method) => {
    requests.push(method)
    return method === 'files.stat'
      ? { id: 's', ok: true, result: { size: 3, isDirectory: false, mtime: 1, ctime: 1 } }
      : { id: 'c', ok: true, result: { contentBase64: 'AAAA', bytesRead: 3, eof: true } }
  },
  subscribe: () => () => {},
  updateTerminalSubscriptionViewport: () => {},
  getState: () => 'connected',
  getReconnectAttempt: () => 0,
  getLastConnectedAt: () => null,
  getGeneration: () => 1,
  onStateChange: () => () => {},
  notifyForeground: () => {},
  close: () => {}
}

const open = (relativePath: string) => ({ action: 'open', worktreeId: 'wt-1', relativePath })
// Each page session builds its own saver.
const newSaver = () =>
  createNativeVideoSaver(
    () => client,
    () => true
  )

function held() {
  let finish = () => {}
  let fail = (_error: Error) => {}
  const promise = new Promise<void>((resolve, reject) => {
    finish = resolve
    fail = reject
  })
  return { promise, finish, fail }
}

// What a refused save must leave alone: host reads, cache folders and files, and the gallery.
const touched = () => structuredClone([requests, phone.folders, [...phone.files], phone.published])

async function expectBusy() {
  const before = touched()
  // A refused save must not release the one still running, so ask again after each refusal.
  for (const path of ['a.mp4', 'b.mov', 'a.mp4']) {
    await expect(newSaver().serve(open(path))).rejects.toMatchObject({ code: 'native_verb_failed' })
  }
  expect(touched()).toEqual(before)
}

beforeEach(() => {
  Object.assign(phone.platform, { OS: 'android', Version: 34 })
  phone.photosAccess = 'undetermined'
  phone.files.clear()
  phone.copying = null
  phone.publishing = null
  for (const list of [phone.folders, phone.published, phone.shared, requests]) {
    list.length = 0
  }
})

describe('one video save at a time', () => {
  it('refuses other saves while a cancelled one is still staging, then frees the slot', async () => {
    const sharer = createNativeFileSharer(
      () => client,
      () => true
    )
    await sharer.serve(open('a.mp4'))
    const copy = held()
    phone.copying = copy.promise
    const saver = newSaver()
    // The shared copy is reused, so staging is a local copy that cancelling cannot stop.
    const saving = saver.serve(open('a.mp4'))
    const settled = expect(saving).rejects.toThrow('cancelled')
    await vi.waitFor(() => expect(phone.folders).toContain('orca-video-save'))
    await saver.serve({ action: 'cancel' })
    saver.dispose()

    await expectBusy()

    copy.finish()
    await settled
    expect(phone.published).toEqual([])
    await newSaver().serve(open('b.mov'))
    expect(phone.published).toEqual([[expect.stringContaining('b.mov'), 'video/quicktime']])
  })

  it.each(['success', 'error'] as const)(
    'refuses other saves until a cancelled gallery copy ends in %s, and leaves Share working',
    async (outcome) => {
      const publish = held()
      phone.publishing = publish.promise
      const saver = newSaver()
      const saving = saver.serve(open('a.mp4'))
      const settled =
        outcome === 'success'
          ? expect(saving).resolves.toEqual({})
          : expect(saving).rejects.toThrow('disk full')
      await vi.waitFor(() => expect(phone.published).toHaveLength(1))
      await saver.serve({ action: 'cancel' })
      saver.dispose()

      await expectBusy()
      await createNativeFileSharer(
        () => client,
        () => true
      ).serve(open('b.mov'))
      expect(phone.shared).toHaveLength(1)
      expect([...phone.files]).toContain(phone.published[0]?.[0])

      if (outcome === 'success') {
        publish.finish()
      } else {
        publish.fail(new Error('disk full'))
      }
      await settled
      phone.publishing = null
      await newSaver().serve(open('a.mp4'))
      expect(phone.published).toHaveLength(2)
      expect(phone.published[1]?.[1]).toBe('video/mp4')
    }
  )
})

describe('who can save a video', () => {
  it.each([
    ['ios', '18.0', true],
    ['android', 28, false],
    ['android', 29, true]
  ] as const)('%s %s: %s', async (OS, Version, supported) => {
    Object.assign(phone.platform, { OS, Version })
    const raw = routeViewOf(MOBILE_WEB_PAGE_ROUTES, '/h/h1/session/w1')
    const original = structuredClone(raw)
    const shown = withSupportedVideoSave(raw)

    expect(raw).toEqual(original)
    expect(raw.routeGrants).toContain(VERB)
    if (supported) {
      expect(shown.routeGrants).toBe(raw.routeGrants)
      expect(shown.pageRouteGrants).toBe(raw.pageRouteGrants)
    } else {
      const without = (grants: readonly string[]) => grants.filter((grant) => grant !== VERB)
      expect(shown.routeGrants).toEqual(without(raw.routeGrants))
      expect(shown.pageRouteGrants).toEqual(
        raw.pageRouteGrants.map(({ pathname, grants }) => ({ pathname, grants: without(grants) }))
      )
    }
    // The docked Files panel opens a preview in the session's document only while the session holds all of its grants.
    const preview = shown.pageRouteGrants.find(({ pathname }) => pathname.includes('/preview/'))
    expect(preview?.grants.filter((grant) => !shown.routeGrants.includes(grant))).toEqual([])

    const saving = newSaver().serve(open('a.mp4'))
    if (supported) {
      await saving
      expect(phone.published).toHaveLength(1)
    } else {
      await expect(saving).rejects.toMatchObject({ code: 'native_verb_ungranted' })
      expect(touched()).toEqual([[], [], [], []])
    }
  })

  it('allows Android to save videos larger than 256 MB while iOS keeps the limit', async () => {
    const oversized = MOBILE_MEDIA_MAX_BYTES + 1
    let sentSize = 0
    const largeClient: RpcClient = {
      ...client,
      sendRequest: async (method, params) => {
        requests.push(method)
        if (method === 'files.stat') {
          return {
            id: 's',
            ok: true,
            result: { size: oversized, isDirectory: false, mtime: 1, ctime: 1 }
          }
        }
        const { offset, length } = params as { offset: number; length: number }
        sentSize = Math.max(sentSize, offset + length)
        return {
          id: 'c',
          ok: true,
          result: {
            contentBase64: Buffer.alloc(length).toString('base64'),
            bytesRead: length,
            eof: offset + length === oversized
          }
        }
      }
    }

    Object.assign(phone.platform, { OS: 'ios', Version: '18.0' })
    const iosSaver = createNativeVideoSaver(
      () => largeClient,
      () => true
    )
    await expect(iosSaver.serve(open('large.mp4'))).rejects.toMatchObject({
      code: 'native_media_too_large'
    })
    expect(phone.published).toEqual([])

    Object.assign(phone.platform, { OS: 'android', Version: 34 })
    const androidSaver = createNativeVideoSaver(
      () => largeClient,
      () => true
    )
    await androidSaver.serve(open('large.mp4'))
    expect(sentSize).toBe(oversized)
    expect(phone.published).toEqual([[expect.stringContaining('large.mp4'), 'video/mp4']])
  })

  it('names an earlier Photos refusal before its first read can fail, and frees the slot', async () => {
    Object.assign(phone.platform, { OS: 'ios', Version: '18.0' })
    phone.photosAccess = 'denied'
    const unreadable: RpcClient = {
      ...client,
      sendRequest: async () => {
        throw new Error('the first read failed')
      }
    }
    const refused = createNativeVideoSaver(
      () => unreadable,
      () => true
    )
    await expect(refused.serve(open('a.mp4'))).rejects.toMatchObject({
      code: 'native_image_permission_denied'
    })

    phone.photosAccess = 'granted'
    await newSaver().serve(open('a.mp4'))
    expect(phone.published).toHaveLength(1)
  })

  it('takes only workspace video paths, and only from a page holding the grant', () => {
    const read = (params: unknown, granted = [VERB]) =>
      readBridgeNativeVerbCall({ method: VERB, granted, params })
    for (const path of ['a.mp4', 'clips/B.MOV', 'c.webm', 'd.m4v']) {
      expect(read(open(path))).toMatchObject({ ok: true })
    }
    expect(read(open('a.mp4'), ['native.file.share'])).toMatchObject({ refusal: 'ungranted' })
    for (const params of [
      open('notes.md'),
      open('song.mp3'),
      open('../a.mp4'),
      open('clips/../../a.mp4'),
      open('/sdcard/a.mp4'),
      open('C:\\clips\\a.mp4'),
      open('a\0.mp4'),
      { ...open('a.mp4'), worktreeId: '' },
      { ...open('a.mp4'), mime: 'image/png' },
      { action: 'open', attachmentPath: '/store/a.mp4' }
    ]) {
      expect(read(params)).toMatchObject({ refusal: 'invalid-params' })
    }
  })
})

// Race: the copy outlives a dropped bridge, so a Retry would save the video twice.
describe('what the page is told when a save ends mid-copy', () => {
  type BridgePair = ReturnType<typeof createFakeBridgePortPair>

  async function pageErrorAfter(
    end: (pair: BridgePair, failCopy: (error: Error) => void) => void
  ): Promise<unknown> {
    const started = held()
    const publish = held()
    phone.onPublishing = started.finish
    phone.publishing = publish.promise
    const saver = newSaver()
    let native: Promise<unknown> = Promise.resolve()
    const pair = createFakeBridgePortPair({
      serveNativeVerb: (_verb, params) => {
        native = saver.serve(params)
        return native
      }
    })
    const sharers: (FileSharer | null)[] = []
    const Page = () => {
      sharers.push(useFileSharer())
      return null
    }
    let renderer: ReactTestRenderer | undefined
    try {
      page.client = pair.client
      await pair.flush()
      act(() => {
        renderer = create(createElement(Page))
      })
      const told = sharers[0]!.saveVideo!({ worktreeId: 'wt-1', relativePath: 'a.mp4' }).then(
        () => 'saved',
        (error: unknown) => error
      )
      const endedEarly = told.then((cause) => {
        throw new Error('the save ended before its copy began', { cause })
      })
      await Promise.race([started.promise, endedEarly])
      end(pair, publish.fail)
      return await told
    } finally {
      publish.finish()
      await native.catch(() => {})
      act(() => renderer?.unmount())
      await disposeBridgePortPair(pair)
      page.client = null
      phone.onPublishing = null
    }
  }

  // The host's answer for a request it never started, by hand: this pair never parks one.
  function dropUnmarked(pair: BridgePair): void {
    const sent = pair.readToShell()
    const save = sent.find((frame) => frame.type === 'request' && frame.method === VERB)
    if (save?.type !== 'request') {
      throw new Error('the page sent no save')
    }
    const error = captureBridgeError(new BridgeHostDisposedError())
    pair.receiveFromShell(clientFrame({ type: 'error', id: save.id, error }))
  }

  it('refuses Retry only when the reply to a running copy is lost', async () => {
    const lost = await pageErrorAfter((pair) => pair.host.dispose())
    expect(lost).toBeInstanceOf(FileShareRefusedError)

    const unmarked = await pageErrorAfter(dropUnmarked)
    expect(unmarked).toMatchObject({ reason: 'bridge_host_disposed' })
    expect(unmarked).not.toBeInstanceOf(FileShareRefusedError)

    const failed = await pageErrorAfter((_pair, failCopy) => failCopy(new Error('disk full')))
    expect(failed).toMatchObject({ reason: 'native_verb_failed' })
    expect(failed).not.toBeInstanceOf(FileShareRefusedError)
  })
})

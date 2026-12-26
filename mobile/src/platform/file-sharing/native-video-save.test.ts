import { beforeEach, describe, expect, it, vi } from 'vitest'

type Phone = {
  platform: { OS: string; Version: number | string }
  files: Set<string>
  folders: string[]
  // Each holds one native step open until the test lets it finish.
  copying: Promise<void> | null
  publishing: Promise<void> | null
  published: [uri: string, mime: string][]
  shared: string[]
}

const phone = vi.hoisted((): Phone => ({
  platform: { OS: 'android', Version: 34 },
  files: new Set(),
  folders: [],
  copying: null,
  publishing: null,
  published: [],
  shared: []
}))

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
    await phone.publishing
  },
  shareFile: async (uri: string) => {
    phone.shared.push(uri)
  }
}))

import { MOBILE_WEB_PAGE_ROUTES } from '../../../../config/scripts/build/mobile-web-app/mobile-web-page-routes.mjs'
import { readBridgeNativeVerbCall } from '../../mobile-web-shell/bridge/native-capabilities/bridge-native-verbs'
import { routeViewOf } from '../../mobile-web-shell/routing/page-route-policy'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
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
    ['ios', '18.0', false],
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

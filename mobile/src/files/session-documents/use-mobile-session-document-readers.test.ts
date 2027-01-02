import { createElement, useState } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ConnectionState } from '../../transport/connection/connection-state'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import type { MobileSessionTab } from '../../session/tabs/mobile-session-tabs'
import { mountFixture } from '../../test-support/mount-fixture'
import { settleFileRead } from './mobile-session-document-read-settlement'
import type { FileDocState, MarkdownDocState } from './session-document-state'
import { useMobileSessionDocumentReaders } from './use-mobile-session-document-readers'

vi.mock('../../source-control/settings/mobile-source-control-settings', () => ({
  useMobileSourceControlSettings: () => ({
    settings: { diffShowWhitespace: false },
    reload: () => {}
  })
}))

type FileTab = Extract<MobileSessionTab, { type: 'file' }>

type DeferredRpc = {
  resolve: (response: RpcResponse) => void
  reject: (error: unknown) => void
}

const FILE_TOO_LARGE_REPLY: RpcResponse = {
  id: 'req-1',
  ok: false,
  error: { code: 'file_too_large', message: 'file_too_large' }
}

const PHOTO_MEDIA = {
  worktreeId: 'wt-1',
  relativePath: 'assets/photo.png',
  mimeType: 'image/png'
}

function makeLargeImageTab(overrides: Partial<FileTab> = {}): FileTab {
  return {
    type: 'file',
    id: 'tab-photo',
    title: 'photo.png',
    filePath: '/repo/assets/photo.png',
    relativePath: 'assets/photo.png',
    mode: 'edit',
    isDirty: false,
    isActive: true,
    ...overrides
  }
}

function createFakeClient(initialState: ConnectionState = 'connected') {
  let state: ConnectionState = initialState
  const pending: DeferredRpc[] = []
  const client = mountFixture<RpcClient>({
    sendRequest: () =>
      new Promise<RpcResponse>((resolve, reject) => {
        pending.push({ resolve, reject })
      }),
    getState: () => state
  })
  return {
    client,
    pending,
    setState(next: ConnectionState) {
      state = next
    }
  }
}

let renderer: ReactTestRenderer | null = null

afterEach(() => {
  if (renderer) {
    const active = renderer
    renderer = null
    act(() => active.unmount())
  }
})

function mountReaders(options: {
  client: RpcClient
  tab?: FileTab
  initialDocs?: Map<string, FileDocState>
}) {
  let readers!: ReturnType<typeof useMobileSessionDocumentReaders>
  let fileDocs: Map<string, FileDocState> = options.initialDocs ?? new Map()
  let setHostId!: (hostId: string) => void

  const markdownDocsRef = { current: new Map<string, MarkdownDocState>() }
  const sessionTabsRef = { current: [options.tab ?? makeLargeImageTab()] }
  function Harness() {
    const [hostId, updateHostId] = useState('host-1')
    setHostId = updateHostId
    const [docs, setFileDocs] = useState<Map<string, FileDocState>>(
      () => new Map(options.initialDocs ?? [])
    )
    const [, setMarkdownDocs] = useState<Map<string, MarkdownDocState>>(() => new Map())
    fileDocs = docs
    readers = useMobileSessionDocumentReaders(
      mountFixture<Parameters<typeof useMobileSessionDocumentReaders>[0]>({
        route: { hostId, worktreeId: 'wt-1' },
        connection: { client: options.client, connState: 'connected' },
        tabState: { sessionTabsRef },
        documents: { markdownDocsRef, setMarkdownDocs, setFileDocs }
      })
    )
    return null
  }

  act(() => {
    renderer = create(createElement(Harness))
  })
  return {
    readers: () => readers,
    doc: (tabId: string) => fileDocs.get(tabId),
    setHostId: (next: string) => act(() => setHostId(next))
  }
}

describe('useMobileSessionDocumentReaders media refresh overlap', () => {
  it('keeps manual refreshMedia across chained overlapping automatic reads without re-remounting later', async () => {
    const fake = createFakeClient('connected')
    const tab = makeLargeImageTab()
    const harness = mountReaders({ client: fake.client, tab })

    let initialRead!: Promise<FileDocState | null>
    await act(async () => {
      initialRead = harness.readers().readFileTab(tab)
    })
    await act(async () => {
      fake.pending.shift()!.resolve(FILE_TOO_LARGE_REPLY)
      await initialRead
    })
    expect(harness.doc(tab.id)).toEqual({ status: 'ready', kind: 'media', media: PHOTO_MEDIA })

    let manualRead!: Promise<FileDocState | null>
    let firstAuto!: Promise<FileDocState | null>
    let secondAuto!: Promise<FileDocState | null>
    await act(async () => {
      manualRead = harness.readers().readFileTab(tab, true, { refreshMedia: true })
      firstAuto = harness.readers().readFileTab(tab)
      secondAuto = harness.readers().readFileTab(tab)
    })
    expect(fake.pending).toHaveLength(3)

    await act(async () => {
      fake.pending.shift()!.resolve(FILE_TOO_LARGE_REPLY)
      fake.pending.shift()!.resolve(FILE_TOO_LARGE_REPLY)
      fake.pending.shift()!.resolve(FILE_TOO_LARGE_REPLY)
      expect(await manualRead).toBeNull()
      expect(await firstAuto).toBeNull()
      await secondAuto
    })

    const afterOverlap = harness.doc(tab.id)
    expect(afterOverlap).toMatchObject({ status: 'ready', kind: 'media', media: PHOTO_MEDIA })
    const firstRefreshSeq =
      afterOverlap?.status === 'ready' && afterOverlap.kind === 'media'
        ? afterOverlap.refreshSeq
        : undefined
    expect(firstRefreshSeq).toBeTypeOf('number')

    // A later automatic read keeps the same settled document instead of remounting again.
    let laterAuto!: Promise<FileDocState | null>
    await act(async () => {
      laterAuto = harness.readers().readFileTab(tab)
    })
    await act(async () => {
      fake.pending.shift()!.resolve(FILE_TOO_LARGE_REPLY)
      await laterAuto
    })
    expect(harness.doc(tab.id)).toBe(afterOverlap)

    // A subsequent manual refresh advances refreshSeq past the prior refresh.
    let secondManual!: Promise<FileDocState | null>
    await act(async () => {
      secondManual = harness.readers().readFileTab(tab, true, { refreshMedia: true })
    })
    await act(async () => {
      fake.pending.shift()!.resolve(FILE_TOO_LARGE_REPLY)
      await secondManual
    })
    const afterSecond = harness.doc(tab.id)
    const secondRefreshSeq =
      afterSecond?.status === 'ready' && afterSecond.kind === 'media'
        ? afterSecond.refreshSeq
        : undefined
    expect(secondRefreshSeq).toBeGreaterThan(firstRefreshSeq!)
  })

  it('retains pending refreshMedia when an inheriting automatic read fails or lands offline during reconnect', async () => {
    const fake = createFakeClient('connected')
    const tab = makeLargeImageTab()
    const initial: FileDocState = { status: 'ready', kind: 'media', media: PHOTO_MEDIA }
    const harness = mountReaders({
      client: fake.client,
      tab,
      initialDocs: new Map([[tab.id, initial]])
    })

    // Manual refresh superseded by an automatic read that rejects mid-flap.
    let manualRead!: Promise<FileDocState | null>
    let failedAuto!: Promise<FileDocState | null>
    await act(async () => {
      manualRead = harness.readers().readFileTab(tab, true, { refreshMedia: true })
      failedAuto = harness.readers().readFileTab(tab)
    })
    await act(async () => {
      fake.pending.shift()!.resolve(FILE_TOO_LARGE_REPLY)
      fake.pending.shift()!.reject(new Error('network_flap'))
      await manualRead
      await failedAuto
    })
    expect(harness.doc(tab.id)).toBe(initial)

    // Next automatic read arrives while still reconnecting: must not remount offline or drop intent.
    fake.setState('reconnecting')
    let offlineAuto!: Promise<FileDocState | null>
    await act(async () => {
      offlineAuto = harness.readers().readFileTab(tab)
    })
    await act(async () => {
      fake.pending.shift()!.resolve(FILE_TOO_LARGE_REPLY)
      await offlineAuto
    })
    expect(harness.doc(tab.id)).toBe(initial)

    // Once reconnected, the next automatic read commits the pending media refresh.
    fake.setState('connected')
    let reconnectedAuto!: Promise<FileDocState | null>
    await act(async () => {
      reconnectedAuto = harness.readers().readFileTab(tab)
    })
    await act(async () => {
      fake.pending.shift()!.resolve(FILE_TOO_LARGE_REPLY)
      await reconnectedAuto
    })
    const settled = harness.doc(tab.id)
    expect(
      settled?.status === 'ready' && settled.kind === 'media' ? settled.refreshSeq : undefined
    ).toBeTypeOf('number')
  })

  it('clears pending refreshMedia on own failure, explicit refreshMedia:false, and host switch', async () => {
    const fake = createFakeClient('connected')
    const tab = makeLargeImageTab()
    const initial: FileDocState = { status: 'ready', kind: 'media', media: PHOTO_MEDIA }
    const harness = mountReaders({
      client: fake.client,
      tab,
      initialDocs: new Map([[tab.id, initial]])
    })

    // Unsuperseded manual refresh failure clears pending intent.
    let failedManual!: Promise<FileDocState | null>
    await act(async () => {
      failedManual = harness.readers().readFileTab(tab, true, { refreshMedia: true })
    })
    await act(async () => {
      fake.pending.shift()!.reject(new Error('network_lost'))
      await failedManual
    })
    let afterFailureAuto!: Promise<FileDocState | null>
    await act(async () => {
      afterFailureAuto = harness.readers().readFileTab(tab)
    })
    await act(async () => {
      fake.pending.shift()!.resolve(FILE_TOO_LARGE_REPLY)
      await afterFailureAuto
    })
    expect(harness.doc(tab.id)).toBe(initial)

    // Explicit refreshMedia:false cancels an in-flight manual refresh even while connected.
    let manualRead!: Promise<FileDocState | null>
    let cancelRead!: Promise<FileDocState | null>
    await act(async () => {
      manualRead = harness.readers().readFileTab(tab, true, { refreshMedia: true })
      cancelRead = harness.readers().readFileTab(tab, true, { refreshMedia: false })
    })
    await act(async () => {
      fake.pending.shift()!.resolve(FILE_TOO_LARGE_REPLY)
      fake.pending.shift()!.resolve(FILE_TOO_LARGE_REPLY)
      await manualRead
      await cancelRead
    })
    expect(harness.doc(tab.id)).toBe(initial)

    // Switching hosts clears pending refresh even when worktreeId and relativePath stay identical.
    let oldHostManual!: Promise<FileDocState | null>
    await act(async () => {
      oldHostManual = harness.readers().readFileTab(tab, true, { refreshMedia: true })
    })
    harness.setHostId('host-2')
    let newHostAuto!: Promise<FileDocState | null>
    await act(async () => {
      newHostAuto = harness.readers().readFileTab(tab)
    })
    await act(async () => {
      fake.pending.shift()!.resolve(FILE_TOO_LARGE_REPLY)
      fake.pending.shift()!.resolve(FILE_TOO_LARGE_REPLY)
      await oldHostManual
      await newHostAuto
    })
    expect(harness.doc(tab.id)).toBe(initial)
  })

  it('replaces a refreshed media doc when the resolved media identity changes under the same refreshSeq', () => {
    const current: FileDocState = {
      status: 'ready',
      kind: 'media',
      media: PHOTO_MEDIA,
      refreshSeq: 2
    }
    const nextMedia = { ...PHOTO_MEDIA, relativePath: 'task/assets/photo.png' }
    const nextDoc: FileDocState = { status: 'ready', kind: 'media', media: nextMedia }

    expect(settleFileRead(current, { status: 'loading' }, nextDoc, 2)).toEqual({
      status: 'ready',
      kind: 'media',
      media: nextMedia,
      refreshSeq: 2
    })
  })
})

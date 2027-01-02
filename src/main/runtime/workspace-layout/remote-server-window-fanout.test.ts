import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BrowserPageAnnotation } from '#shared/browser/element-grab/browser-grab-types'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import { MAIN_WINDOW_KEY, workspaceIdentityOf } from '#shared/window-ownership/window-claims'
import type { WorkspaceShare } from '#shared/window-ownership/window-group-claims'
import type { WorkspaceLayoutStreamFrame } from '#shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import { RemoteServerLayoutCache } from './remote-server-layout-cache'
import { applyRemoteDesktopOverlayPatch } from './remote-server-overlay-drafts'
import { RemoteServerPureClientPartitions } from './remote-server-pure-client-partitions'
import { RemoteServerWindowFanout } from './remote-server-window-fanout'

const ENV = 'env-fanout-1'
const HOST_ID = toRuntimeExecutionHostId(ENV)
const WS_A = 'repo::/ws-a'

describe('RemoteServerWindowFanout (ipc#8 and ipc#10)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('sends an unsaved text along with its tab and keeps it until the new window has saved it', () => {
    const cache = new RemoteServerLayoutCache(ENV)
    const partitions = new RemoteServerPureClientPartitions()
    partitions.onPureClientActivated(ENV)
    const editorRow = (id: string, entityId: string) => ({
      id,
      kind: 'editor' as const,
      entityId,
      executionHostId: 'local' as const,
      createdAt: 1,
      customTitle: null,
      color: null
    })
    const file = (name: string) => ({
      filePath: `/ws-a/${name}`,
      relativePath: name,
      worktreeId: WS_A,
      language: 'plaintext'
    })
    const applied = cache.applyFrame({
      type: 'snapshot',
      epoch: 'ep-1',
      seq: 1,
      workspaces: [
        {
          key: WS_A,
          layout: {
            worktreeId: WS_A,
            groups: [
              { id: 'g-1', tabIds: ['tab-a'] },
              { id: 'g-2', tabIds: ['tab-b'] }
            ],
            tabs: [editorRow('tab-a', '/ws-a/a.txt'), editorRow('tab-b', '/ws-a/b.txt')],
            editorFiles: [file('a.txt'), file('b.txt')],
            browserTabs: []
          }
        }
      ]
    })
    expect(applied.kind).toBe('reset')
    let mainShare: WorkspaceShare = { kind: 'all' }
    let tabWindowShare: WorkspaceShare = { kind: 'none' }
    const shareForWindow = (w: string) => (w === MAIN_WINDOW_KEY ? mainShare : tabWindowShare)
    const layouts = { cacheFor: () => cache, shareForWindow, partitions }
    const fanout = new RemoteServerWindowFanout(
      cache,
      shareForWindow,
      () => {},
      () => partitions.readDesktopOverlay(ENV)
    )
    const keptTexts = () =>
      partitions
        .readDesktopOverlay(ENV)
        ?.openFilesWithDrafts?.[WS_A]?.map((kept) => kept.dirtyDraftContent)
    const [keyA, keyB] = [`${WS_A}\0/ws-a/a.txt`, `${WS_A}\0/ws-a/b.txt`]
    applyRemoteDesktopOverlayPatch(layouts, ENV, MAIN_WINDOW_KEY, {
      draftsSet: {
        [keyA]: { ...file('a.txt'), dirtyDraftContent: 'text a' },
        [keyB]: { ...file('b.txt'), dirtyDraftContent: 'text b', fromProjectMove: true }
      }
    })

    mainShare = { kind: 'groups', groupIds: new Set(['g-1']) }
    tabWindowShare = { kind: 'groups', groupIds: new Set(['g-2']) }
    // The old window lets go of b.txt before the new one has started, and saved a.txt itself.
    applyRemoteDesktopOverlayPatch(layouts, ENV, MAIN_WINDOW_KEY, { draftsRemove: [keyA, keyB] })
    expect(keptTexts()).toEqual(['text b'])

    const frames: WorkspaceLayoutStreamFrame[] = []
    fanout.subscribe({
      subscriptionId: 's-tab',
      windowKey: 'tab-window',
      emit: (frame) => frames.push(frame)
    })
    expect(frames[0]?.type === 'snapshot' && frames[0].workspaces[0]?.layout.editorDrafts).toEqual({
      'editor::env-fanout-1:%2Fws-a%2Fb.txt': { dirtyDraftContent: 'text b', fromProjectMove: true }
    })

    // The new window goes away before it saved: the tab is back in main, with its text.
    const mainFrames: WorkspaceLayoutStreamFrame[] = []
    fanout.subscribe({
      subscriptionId: 's-main',
      windowKey: MAIN_WINDOW_KEY,
      emit: (frame) => mainFrames.push(frame)
    })
    const textBackInMain = (): string | undefined => {
      mainShare = { kind: 'groups', groupIds: new Set(['g-1', 'g-2']) }
      tabWindowShare = { kind: 'none' }
      fanout.publishOwnerChange([workspaceIdentityOf(HOST_ID, WS_A)])
      const frame = mainFrames.at(-1)
      const change = frame?.type === 'records' ? frame.workspaces[0] : undefined
      const drafts = change?.change === 'layout' ? change.layout.editorDrafts : undefined
      return Object.values(drafts ?? {})[0]?.dirtyDraftContent
    }
    expect(textBackInMain()).toBe('text b')

    mainShare = { kind: 'groups', groupIds: new Set(['g-1']) }
    tabWindowShare = { kind: 'groups', groupIds: new Set(['g-2']) }
    fanout.publishOwnerChange([workspaceIdentityOf(HOST_ID, WS_A)])
    applyRemoteDesktopOverlayPatch(layouts, ENV, 'tab-window', {
      draftsSet: { [keyB]: { ...file('b.txt'), dirtyDraftContent: 'typed there' } }
    })
    expect(textBackInMain()).toBe('typed there')

    mainShare = { kind: 'groups', groupIds: new Set(['g-1']) }
    tabWindowShare = { kind: 'groups', groupIds: new Set(['g-2']) }
    // Saved or discarded in the new window: no copy stays.
    applyRemoteDesktopOverlayPatch(layouts, ENV, 'tab-window', { draftsRemove: [keyB] })
    expect(keptTexts()).toBeUndefined()
    partitions.dispose()
  })

  it('keeps the text of a workspace another window took over while its server was never reached', () => {
    const partitions = new RemoteServerPureClientPartitions()
    partitions.onPureClientActivated(ENV)
    let share: WorkspaceShare = { kind: 'all' }
    const layouts = {
      cacheFor: () => new RemoteServerLayoutCache(ENV),
      shareForWindow: () => share,
      partitions
    }
    const key = `${WS_A}\0/ws-a/a.txt`
    const draft = {
      filePath: '/ws-a/a.txt',
      relativePath: 'a.txt',
      worktreeId: WS_A,
      language: 'plaintext',
      dirtyDraftContent: 'text'
    }
    const setThenRemove = () => {
      applyRemoteDesktopOverlayPatch(layouts, ENV, MAIN_WINDOW_KEY, { draftsSet: { [key]: draft } })
      applyRemoteDesktopOverlayPatch(layouts, ENV, MAIN_WINDOW_KEY, { draftsRemove: [key] })
      return partitions.readDesktopOverlay(ENV)?.openFilesWithDrafts?.[WS_A]
    }
    expect(setThenRemove()).toBeUndefined()
    share = { kind: 'none' }
    expect(setThenRemove()).toEqual([draft])
    partitions.dispose()
  })

  it('carries browser annotations for paired-server tabs across detach, re-attach, and clears on removal', () => {
    const profileDir = mkdtempSync(join(tmpdir(), 'orca-fanout-ann-'))
    const cache = new RemoteServerLayoutCache(ENV)
    const partitions = new RemoteServerPureClientPartitions()
    partitions.initialize(profileDir, {
      getLiveWindowKeys: () => [MAIN_WINDOW_KEY, 'tab-window']
    })
    partitions.onPureClientActivated(ENV)
    try {
      const rect = { x: 0, y: 0, width: 100, height: 32 }
      const note = (comment: string): BrowserPageAnnotation => ({
        id: `note-${comment}`,
        browserPageId: 'page-dev',
        comment,
        intent: 'fix',
        priority: 'important',
        createdAt: '2026-12-29T10:00:00.000Z',
        payload: {
          page: {
            title: 'Dev',
            sanitizedUrl: 'http://localhost:3000',
            viewportWidth: 1280,
            viewportHeight: 800,
            scrollX: 0,
            scrollY: 0,
            devicePixelRatio: 1,
            capturedAt: '2026-12-29T10:00:00.000Z'
          },
          target: {
            tagName: 'button',
            selector: 'button.submit',
            textSnippet: 'Submit',
            htmlSnippet: '<button class="submit">Submit</button>',
            attributes: {},
            accessibility: {
              accessibleName: 'Submit',
              role: 'button',
              ariaLabel: null,
              ariaLabelledBy: null
            },
            rectViewport: rect,
            rectPage: rect,
            computedStyles: {
              display: 'block',
              position: 'static',
              width: '100px',
              height: '32px',
              margin: '0px',
              padding: '0px',
              color: 'black',
              backgroundColor: 'white',
              border: 'none',
              borderRadius: '0px',
              fontFamily: 'sans-serif',
              fontSize: '14px',
              fontWeight: '400',
              lineHeight: '20px',
              textAlign: 'left',
              zIndex: 'auto'
            }
          },
          nearbyText: [],
          ancestorPath: [],
          screenshot: null
        }
      })
      cache.applyFrame({
        type: 'snapshot',
        epoch: 'ep-1',
        seq: 1,
        workspaces: [
          {
            key: WS_A,
            layout: {
              worktreeId: WS_A,
              tabs: [
                {
                  id: 'editor-row',
                  kind: 'editor',
                  entityId: '/ws-a/a.txt',
                  executionHostId: HOST_ID,
                  createdAt: 1,
                  customTitle: null,
                  color: null
                },
                {
                  id: 'browser-row',
                  kind: 'browser',
                  entityId: 'btab-1',
                  executionHostId: HOST_ID,
                  createdAt: 2,
                  customTitle: null,
                  color: null
                }
              ],
              editorFiles: [
                {
                  filePath: '/ws-a/a.txt',
                  relativePath: 'a.txt',
                  language: 'plaintext'
                }
              ],
              groups: [
                { id: 'g-1', tabIds: ['editor-row'] },
                { id: 'g-2', tabIds: ['browser-row'] }
              ],
              browserTabs: [
                {
                  id: 'btab-1',
                  pageIds: ['page-dev'],
                  clientHost: { browserHostClientId: 'desktop-a', savedAt: 1 }
                }
              ]
            }
          }
        ]
      })
      let mainShare: WorkspaceShare = { kind: 'all' }
      let tabShare: WorkspaceShare = { kind: 'none' }
      const shareForWindow = (w: string) => (w === MAIN_WINDOW_KEY ? mainShare : tabShare)
      const layouts = { cacheFor: () => cache, shareForWindow, partitions }
      const fanout = new RemoteServerWindowFanout(
        cache,
        shareForWindow,
        () => {},
        () => partitions.readDesktopOverlay(ENV)
      )

      // Annotate in main, then detach the browser tab to tab-window.
      applyRemoteDesktopOverlayPatch(layouts, ENV, MAIN_WINDOW_KEY, {
        browserAnnotationsSet: {
          'page-dev': { worktreeId: WS_A, annotations: [note('fix button')] }
        }
      })
      mainShare = { kind: 'groups', groupIds: new Set(['g-1']) }
      tabShare = { kind: 'groups', groupIds: new Set(['g-2']) }
      applyRemoteDesktopOverlayPatch(layouts, ENV, MAIN_WINDOW_KEY, {
        browserAnnotationsRemove: ['page-dev']
      })
      // Still held in tab-window's group, so main keeps the annotation instead of dropping it.
      expect(
        partitions.readDesktopOverlay(ENV)?.browserAnnotationsByPageId?.['page-dev']?.[0]?.comment
      ).toBe('fix button')

      const tabFrames: WorkspaceLayoutStreamFrame[] = []
      fanout.subscribe({
        subscriptionId: 's-tab',
        windowKey: 'tab-window',
        emit: (frame) => tabFrames.push(frame)
      })
      expect(
        tabFrames[0]?.type === 'snapshot' &&
          tabFrames[0].workspaces[0]?.layout.browserAnnotationsByPageId?.['page-dev']?.[0]?.comment
      ).toBe('fix button')

      // Edit in tab-window, then re-attach to main; main receives the updated annotation.
      const mainFrames: WorkspaceLayoutStreamFrame[] = []
      fanout.subscribe({
        subscriptionId: 's-main',
        windowKey: MAIN_WINDOW_KEY,
        emit: (frame) => mainFrames.push(frame)
      })
      applyRemoteDesktopOverlayPatch(layouts, ENV, 'tab-window', {
        browserAnnotationsSet: {
          'page-dev': { worktreeId: WS_A, annotations: [note('fix button v2')] }
        }
      })
      mainShare = { kind: 'groups', groupIds: new Set(['g-1', 'g-2']) }
      tabShare = { kind: 'none' }
      fanout.publishOwnerChange([workspaceIdentityOf(HOST_ID, WS_A)])
      const backFrame = mainFrames.at(-1)
      const backChange = backFrame?.type === 'records' ? backFrame.workspaces[0] : undefined
      expect(
        backChange?.change === 'layout' &&
          backChange.layout.browserAnnotationsByPageId?.['page-dev']?.[0]?.comment
      ).toBe('fix button v2')

      // Sending/clearing annotations in main while tab-window is still live drops both buckets.
      applyRemoteDesktopOverlayPatch(layouts, ENV, MAIN_WINDOW_KEY, {
        browserAnnotationsRemove: ['page-dev']
      })
      expect(partitions.readDesktopOverlay(ENV)?.browserAnnotationsByPageId).toBeUndefined()
    } finally {
      partitions.dispose()
      rmSync(profileDir, { recursive: true, force: true })
    }
  })

  it('tags removed changes with reason window-transfer on ownership transfer but omits reason on true server deletion', () => {
    const cache = new RemoteServerLayoutCache(ENV)
    cache.applyFrame({
      type: 'snapshot',
      epoch: 'e-transfer',
      seq: 1,
      workspaces: [
        {
          key: WS_A,
          layout: {
            worktreeId: WS_A,
            groups: [{ id: 'g-1', tabIds: ['tab-1'] }],
            tabs: [
              {
                id: 'tab-1',
                kind: 'editor',
                entityId: '/ws-a/f1.ts',
                executionHostId: 'local',
                createdAt: 1,
                customTitle: null,
                color: null
              }
            ],
            editorFiles: [],
            browserTabs: []
          }
        }
      ]
    })
    let shareA: WorkspaceShare = { kind: 'all' }
    let shareB: WorkspaceShare = { kind: 'none' }
    const fanout = new RemoteServerWindowFanout(
      cache,
      (w) => (w === MAIN_WINDOW_KEY ? shareA : shareB),
      () => {}
    )
    const framesA: WorkspaceLayoutStreamFrame[] = []
    const framesB: WorkspaceLayoutStreamFrame[] = []
    fanout.subscribe({
      subscriptionId: 'sa',
      windowKey: MAIN_WINDOW_KEY,
      emit: (f) => framesA.push(f)
    })
    fanout.subscribe({ subscriptionId: 'sb', windowKey: 'ws-win-2', emit: (f) => framesB.push(f) })

    // Transfer ownership from main (A) to secondary window (B) while workspace stays on server.
    shareA = { kind: 'none' }
    shareB = { kind: 'all' }
    fanout.publishOwnerChange([workspaceIdentityOf(HOST_ID, WS_A)])

    const transferFrame = framesA.at(-1)
    expect(transferFrame?.type).toBe('records')
    if (transferFrame?.type === 'records') {
      expect(transferFrame.workspaces).toEqual([
        { key: WS_A, change: 'removed', reason: 'window-transfer' }
      ])
    }

    // Now the server genuinely deletes WS_A while window B owns it -> removed has NO transfer reason.
    const removedResult = cache.applyFrame({
      type: 'records',
      epoch: 'e-transfer',
      seq: 2,
      workspaces: [{ key: WS_A, change: 'removed' }]
    })
    expect(removedResult.kind).toBe('records')
    if (removedResult.kind !== 'resync') {
      fanout.fanout(removedResult)
    }
    const serverDeleteFrame = framesB.at(-1)
    expect(serverDeleteFrame?.type).toBe('records')
    if (serverDeleteFrame?.type === 'records') {
      expect(serverDeleteFrame.workspaces).toEqual([{ key: WS_A, change: 'removed' }])
    }
  })
})

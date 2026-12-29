// @vitest-environment happy-dom

import { Profiler } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { DocPreviewGrantRequest } from '../../../../../preload/api/document-preview/doc-preview-api'
import type { BrowserPage } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import type { DocPreviewFailure } from '../../../../../shared/document-preview/doc-preview-scheme'
import type { RuntimeEnvironmentStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { TooltipProvider } from '@/components/ui/tooltip'
import * as docPreviewGrants from '@/lib/browser/documents/doc-preview-grants'
import {
  ensureDocPreviewGrant,
  releaseDocPreviewGrant,
  type DocPreviewGrantLocation
} from '@/lib/browser/documents/doc-preview-grants'
import { isEntryDocPreviewUrl } from '@/lib/browser/documents/doc-preview-host-readiness'
import { provideFocusedHostEnvironmentId } from '@/runtime/rpc/calls/runtime-rpc-background-read'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { HtmlDocPreview } from './HtmlDocPreview'
import { WorkspaceDocPagePane } from './workspace-doc-page-pane'

const openExternally = vi.hoisted(() => vi.fn())
vi.mock('./doc-preview-document-actions', () => ({
  openDocPreviewExternally: openExternally,
  openDocPreviewSource: vi.fn()
}))

const GRANT_ID = 'a'.repeat(32)
const initialStore = useAppStore.getState()
const usedPreviewIds = new Set<string>()
const originalUserActivation = Object.getOwnPropertyDescriptor(navigator, 'userActivation')

afterEach(() => {
  cleanup()
  for (const id of usedPreviewIds) {
    releaseDocPreviewGrant(id)
  }
  usedPreviewIds.clear()
  provideFocusedHostEnvironmentId(() => null)
  if (originalUserActivation) {
    Object.defineProperty(navigator, 'userActivation', originalUserActivation)
  } else {
    Reflect.deleteProperty(navigator, 'userActivation')
  }
  useAppStore.setState(initialStore, true)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('opens the document that loaded after the page rewrites its own address', async () => {
  let reportFailure = (_failure: DocPreviewFailure): void => {}
  vi.stubGlobal('api', {
    browser: { setAnnotationViewportBridge: async () => true },
    ui: { onZoomBrowserPage: () => () => {} },
    docPreview: {
      mintGrant: async () => ({
        grantId: GRANT_ID,
        url: `orca-preview://${GRANT_ID}/docs/index.html`
      }),
      revokeGrant: async () => true,
      onExternalLink: () => () => {},
      onLoadFailure: (callback: typeof reportFailure) => {
        reportFailure = callback
        return () => {}
      }
    }
  })
  useAppStore.setState({
    startupWorktreeRefreshCompleted: true,
    runtimeEnvironmentCatalogSettled: true,
    worktreesByRepo: {
      repo: [
        makeWorktree({
          id: 'wt',
          repoId: 'repo',
          path: '/repo',
          hostId: 'runtime:env',
          runtimeOwnerEnvironmentId: 'env'
        })
      ]
    }
  })
  usedPreviewIds.add('page')
  const { container } = render(
    <TooltipProvider>
      <ConfirmationDialogProvider>
        <HtmlDocPreview
          previewId="page"
          browserWorkspaceId="browser"
          filePath="/repo/docs/index.html"
          relativePath="docs/index.html"
          worktreeId="wt"
          worktreeRoot="/repo"
          hostLabel={null}
          chromeShortcutScope="focused"
        />
      </ConfirmationDialogProvider>
    </TooltipProvider>
  )
  const guest = await waitFor(() => {
    const webview = container.querySelector('webview')
    if (!webview) {
      throw new Error('Preview guest not attached')
    }
    return webview
  })
  let guestUrl = `orca-preview://${GRANT_ID}/docs/report.html`
  Object.assign(guest, {
    canGoBack: () => true,
    canGoForward: () => false,
    getURL: () => guestUrl
  })

  act(() => {
    guest.dispatchEvent(Object.assign(new Event('did-navigate'), { url: guestUrl }))
    reportFailure({
      grantId: GRANT_ID,
      reason: 'network-blocked',
      count: 1,
      hosts: ['cdn.example.com'],
      hostCount: 1
    })
    // history.replaceState() commits no document.
    guestUrl = `orca-preview://${GRANT_ID}/private.html`
    guest.dispatchEvent(Object.assign(new Event('did-navigate-in-page'), { url: guestUrl }))
  })
  fireEvent.click(screen.getByRole('button', { name: 'Open in system browser' }))

  expect(openExternally).toHaveBeenCalledWith(
    expect.objectContaining({ filePath: '/repo/docs/report.html' })
  )
})

type HostKind = 'live' | 'connecting' | 'offline'
const LIVE_STATUS: RuntimeStatus = {
  runtimeId: 'runtime-1',
  rendererGraphEpoch: 0,
  graphStatus: 'ready',
  authoritativeWindowId: null,
  liveTabCount: 0,
  liveLeafCount: 0
}
const grantIdFor = (n: number) => `${String(n).padStart(2, '0')}${'b'.repeat(30)}`
const grantUrlFor = (n: number, rel = 'docs/index.html') => `orca-preview://${grantIdFor(n)}/${rel}`
const makeHostStatus = (envId: string, kind: HostKind, epoch = 1): RuntimeEnvironmentStatus => {
  const status = kind === 'live' ? LIVE_STATUS : null
  const verification =
    kind === 'live' ? 'verified' : kind === 'connecting' ? 'checking' : 'unavailable'
  const transport =
    kind === 'live' ? 'ready' : kind === 'connecting' ? 'connecting' : 'disconnected'
  return {
    status,
    checkedAt: epoch * 1000,
    connectionGeneration: 1,
    hostContactEpoch: epoch,
    snapshot: {
      environmentId: envId,
      pairingRevision: 1,
      sequence: epoch,
      checkedAt: epoch * 1000,
      status,
      verification,
      transport
    }
  }
}
const statusMap = (...entries: [string, HostKind, number][]) =>
  new Map(entries.map(([id, kind, epoch]) => [id, makeHostStatus(id, kind, epoch)]))
const setHosts = (
  entries: [string, HostKind, number][],
  extra?: Partial<ReturnType<typeof useAppStore.getState>>
) =>
  act(() => {
    useAppStore.setState({ ...extra, runtimeStatusByEnvironmentId: statusMap(...entries) })
  })
const makeRemoteWorktree = (id: string, envId: string, path = '/repo') =>
  makeWorktree({
    id,
    repoId: 'repo',
    path,
    hostId: `runtime:${envId}`,
    runtimeOwnerEnvironmentId: envId
  })

function stubApi() {
  let reportFailure = (_failure: DocPreviewFailure): void => {}
  let next = 0
  const mintGrant = vi.fn(async (req: DocPreviewGrantRequest) => {
    next += 1
    const grantId = grantIdFor(next)
    return { grantId, url: `orca-preview://${grantId}/${req.entryRelativePath}` }
  })
  const revokeGrant = vi.fn(async () => true)
  const telemetryTrack = vi.fn(async () => true)
  vi.stubGlobal('api', {
    browser: {
      setAnnotationViewportBridge: async () => true,
      onGrabModeToggle: () => () => {},
      onGrabActionShortcut: () => () => {}
    },
    ui: { onZoomBrowserPage: () => () => {} },
    telemetryTrack,
    docPreview: {
      mintGrant,
      revokeGrant,
      onExternalLink: () => () => {},
      onLoadFailure: (cb: typeof reportFailure) => {
        reportFailure = cb
        return () => {}
      }
    }
  })
  return {
    mintGrant,
    revokeGrant,
    telemetryTrack,
    emitFailure: (f: DocPreviewFailure) => reportFailure(f)
  }
}

const seedWorktree = (worktreeId: string, envId: string, kind?: HostKind, startupSettled = true) =>
  useAppStore.setState({
    startupWorktreeRefreshCompleted: startupSettled,
    runtimeEnvironmentCatalogSettled: startupSettled,
    runtimeEnvironmentCatalogHydrated: startupSettled,
    worktreesByRepo: { repo: [makeRemoteWorktree(worktreeId, envId)] },
    runtimeStatusByEnvironmentId: kind ? statusMap([envId, kind, 1]) : new Map()
  })

const seedColdFolder = (...entries: [string, HostKind, number][]) =>
  useAppStore.setState({
    startupWorktreeRefreshCompleted: false,
    runtimeEnvironmentCatalogSettled: false,
    runtimeEnvironmentCatalogHydrated: false,
    folderWorkspaces: [],
    runtimeStatusByEnvironmentId: statusMap(...entries)
  })

const wrap = (child: React.JSX.Element) => (
  <TooltipProvider>
    <ConfirmationDialogProvider>{child}</ConfirmationDialogProvider>
  </TooltipProvider>
)

const remoteEl = (
  previewId: string,
  worktreeId: string,
  envId: string | null,
  opts?: { filePath?: string; relativePath?: string; worktreeRoot?: string | null }
) => (
  <HtmlDocPreview
    previewId={previewId}
    browserWorkspaceId="browser"
    filePath={opts?.filePath ?? '/repo/docs/index.html'}
    relativePath={opts?.relativePath ?? 'docs/index.html'}
    worktreeId={worktreeId}
    worktreeRoot={opts?.worktreeRoot === undefined ? '/repo' : opts.worktreeRoot}
    hostLabel={null}
    runtimeEnvironmentId={envId}
    chromeShortcutScope="focused"
  />
)

function renderRemote(
  previewId: string,
  worktreeId: string,
  envId: string,
  opts?: { filePath?: string; relativePath?: string; onRender?: () => void }
) {
  usedPreviewIds.add(previewId)
  const el = remoteEl(previewId, worktreeId, envId, opts)
  return render(
    wrap(
      opts?.onRender ? (
        <Profiler id={previewId} onRender={() => opts.onRender?.()}>
          {el}
        </Profiler>
      ) : (
        el
      )
    )
  )
}

function renderFolderPane(id: string, worktreeId: string, filePath: string) {
  usedPreviewIds.add(id)
  const page: BrowserPage = {
    id,
    workspaceId: 'browser',
    worktreeId,
    url: '',
    title: 'index.html',
    loading: false,
    faviconUrl: null,
    canGoBack: false,
    canGoForward: false,
    loadError: null,
    createdAt: 1,
    docLocation: { kind: 'workspace-doc', worktreeId, filePath }
  }
  return render(wrap(<WorkspaceDocPagePane page={page} isActive chromeShortcutScope="focused" />))
}

const dispatchNavStart = (guest: Element, url: string) =>
  guest.dispatchEvent(
    Object.assign(new Event('did-start-navigation'), { url, isInPlace: false, isMainFrame: true })
  )

const dispatchHttp = (guest: Element, url: string, code: number) =>
  guest.dispatchEvent(
    Object.assign(new Event('did-frame-navigate'), {
      url,
      httpResponseCode: code,
      httpStatusText: code === 200 ? 'OK' : 'Not Found',
      isMainFrame: true,
      frameProcessId: 1,
      frameRoutingId: 1
    })
  )

function finishLoad(guest: Element, url: string, status = 200) {
  const reload = vi.fn()
  Object.assign(guest, {
    canGoBack: () => false,
    canGoForward: () => false,
    getURL: () => url,
    reload
  })
  act(() => {
    dispatchHttp(guest, url, status)
    guest.dispatchEvent(new Event('did-stop-loading'))
  })
  return { reload }
}

function failLoad(
  guest: Element,
  api: ReturnType<typeof stubApi>,
  grantNum: number,
  rel = 'docs/index.html',
  stopFirst = false
) {
  const grantId = grantIdFor(grantNum)
  const url = grantUrlFor(grantNum, rel)
  Object.assign(guest, {
    canGoBack: () => false,
    canGoForward: () => false,
    getURL: () => url,
    reload: vi.fn()
  })
  act(() => {
    dispatchHttp(guest, url, 404)
    if (stopFirst) {
      guest.dispatchEvent(new Event('did-stop-loading'))
      api.emitFailure({ grantId, relativePath: rel, reason: 'unreadable' })
    } else {
      api.emitFailure({ grantId, relativePath: rel, reason: 'unreadable' })
      guest.dispatchEvent(new Event('did-stop-loading'))
    }
  })
}

const waitForGuest = (container: HTMLElement, exclude?: Element | null) =>
  waitFor(() => {
    const webview = container.querySelector('webview')
    if (!webview || (exclude && webview === exclude)) {
      throw new Error('Expected preview guest webview to attach')
    }
    return webview
  })

const setUserActivation = (isActive: boolean) =>
  Object.defineProperty(navigator, 'userActivation', {
    configurable: true,
    value: { isActive, hasBeenActive: isActive }
  })

it('waits during cold-start folder catalog hydration via WorkspaceDocPagePane, then loads automatically', async () => {
  const api = stubApi()
  seedColdFolder(['env-1', 'live', 1])
  const { container } = renderFolderPane(
    'cold-folder',
    'folder:fw-remote',
    '/srv/bots/group/docs/index.html'
  )
  expect(container.querySelector('webview')).toBeNull()
  expect(container.querySelector('.animate-spin')).not.toBeNull()
  expect(api.mintGrant).not.toHaveBeenCalled()

  act(() => {
    useAppStore.setState({
      startupWorktreeRefreshCompleted: true,
      runtimeEnvironmentCatalogSettled: true,
      runtimeEnvironmentCatalogHydrated: true,
      folderWorkspaces: [
        makeFolderWorkspace({
          id: 'fw-remote',
          folderPath: '/srv/bots/group',
          executionHostId: 'runtime:env-1'
        })
      ]
    })
  })
  const guest = await waitForGuest(container)
  expect(guest.getAttribute('src')).toBe(grantUrlFor(1))
  expect(api.mintGrant.mock.calls[0]?.[0]?.wake).toBe(false)
  finishLoad(guest, grantUrlFor(1))
  expect(api.telemetryTrack).toHaveBeenCalledWith('remote_outcome_observed', {
    key: 'doc_preview_recover_ok'
  })
})

it('waits while paired host is connecting after startup settles, then loads once live', async () => {
  const api = stubApi()
  seedWorktree('wt-connecting', 'env-2', 'connecting')
  const { container } = renderRemote('cold-connecting', 'wt-connecting', 'env-2')
  expect(container.querySelector('webview')).toBeNull()
  expect(api.mintGrant).not.toHaveBeenCalled()

  setHosts([['env-2', 'live', 2]])
  const guest = await waitForGuest(container)
  expect(guest.getAttribute('src')).toBe(grantUrlFor(1))
  finishLoad(guest, grantUrlFor(1))
  expect(api.telemetryTrack).toHaveBeenCalledWith('remote_outcome_observed', {
    key: 'doc_preview_recover_ok'
  })
})

it('ends the cold-start wait when catalog settles after a failed list, and recovers on late metadata', async () => {
  const api = stubApi()
  seedColdFolder()
  const { container } = renderFolderPane(
    'failed-catalog',
    'folder:fw-late',
    '/srv/late/docs/index.html'
  )
  expect(container.querySelector('.animate-spin')).not.toBeNull()
  expect(api.mintGrant).not.toHaveBeenCalled()

  act(() => {
    useAppStore.setState({
      startupWorktreeRefreshCompleted: true,
      runtimeEnvironmentCatalogSettled: true,
      runtimeEnvironmentCatalogHydrated: false
    })
  })
  await waitFor(() => expect(container.querySelector('.animate-spin')).toBeNull())
  expect(api.telemetryTrack).not.toHaveBeenCalled()

  setHosts([['env-late', 'live', 1]], {
    runtimeEnvironmentCatalogHydrated: true,
    folderWorkspaces: [
      makeFolderWorkspace({
        id: 'fw-late',
        folderPath: '/srv/late',
        executionHostId: 'runtime:env-late'
      })
    ]
  })
  const guest = await waitForGuest(container)
  expect(guest.getAttribute('src')).toBe(grantUrlFor(1))
})

it('lets explicit manual Refresh bypass a passive host wait without forcing wake on another host', async () => {
  const api = stubApi()
  const wslEnv = 'relayed-wsl:paired-1:wsl-attached'
  provideFocusedHostEnvironmentId(() => 'other-focused-env')
  setUserActivation(true)
  seedWorktree('wt-attached-wsl', wslEnv, 'connecting')

  const { container } = renderRemote('manual-refresh-bypass', 'wt-attached-wsl', wslEnv)
  expect(container.querySelector('webview')).toBeNull()
  expect(api.mintGrant).not.toHaveBeenCalled()

  fireEvent.click(screen.getByRole('button', { name: 'Reload preview' }))
  const guest = await waitForGuest(container)
  expect(guest.getAttribute('src')).toBe(grantUrlFor(1))
  expect(api.mintGrant.mock.calls[0]?.[0]?.wake).toBe(false)
})

it('recovers an offline preview on reconnect and retains zero host-status churn once loaded', async () => {
  const api = stubApi()
  seedWorktree('wt-offline', 'env-3', 'offline')
  let renderCount = 0
  const { container } = renderRemote('offline-recover', 'wt-offline', 'env-3', {
    onRender: () => {
      renderCount += 1
    }
  })

  const firstGuest = await waitForGuest(container)
  failLoad(firstGuest, api, 1)
  expect(container.querySelector('.animate-spin')).toBeNull()
  expect(api.telemetryTrack).not.toHaveBeenCalled()

  setHosts([['env-3', 'live', 2]])
  const secondGuest = await waitForGuest(container, firstGuest)
  expect(api.revokeGrant).toHaveBeenCalledWith(grantIdFor(1))
  const { reload } = finishLoad(secondGuest, grantUrlFor(2))
  expect(api.telemetryTrack).toHaveBeenCalledWith('remote_outcome_observed', {
    key: 'doc_preview_recover_ok'
  })

  // Settled loaded preview: disconnect + reconnect keeps the identical DOM guest with zero readiness churn.
  renderCount = 0
  const keyBuildSpy = vi.spyOn(docPreviewGrants, 'docPreviewGrantRequestKey')
  setHosts([['env-3', 'offline', 2]])
  setHosts([['env-3', 'live', 3]])
  expect(container.querySelector('webview')).toBe(secondGuest)
  expect(renderCount).toBe(0)
  expect(keyBuildSpy).not.toHaveBeenCalled()
  expect(reload).not.toHaveBeenCalled()
  expect(api.mintGrant).toHaveBeenCalledTimes(2)
})

it('recovers immediately when host connects while a pre-connect read failure is still in flight', async () => {
  const api = stubApi()
  seedWorktree('wt-inflight', 'env-4', 'offline')
  const { container } = renderRemote('inflight-race', 'wt-inflight', 'env-4')
  const firstGuest = await waitForGuest(container)

  setHosts([['env-4', 'live', 2]])
  failLoad(firstGuest, api, 1)
  const recoveredGuest = await waitForGuest(container, firstGuest)
  expect(recoveredGuest.getAttribute('src')).toBe(grantUrlFor(2))
  expect(api.revokeGrant).toHaveBeenCalledWith(grantIdFor(1))
})

it('keeps wake false on automatic relayed WSL recovery even during active user gesture on the same host', async () => {
  const api = stubApi()
  const wslEnv = 'relayed-wsl:paired-1:wsl-1'
  seedWorktree('wt-wsl', wslEnv, undefined, false)
  const { container } = renderRemote('relayed-wsl-passive', 'wt-wsl', wslEnv)
  const firstGuest = await waitForGuest(container)
  expect(api.mintGrant.mock.calls[0]?.[0]?.wake).toBe(false)
  failLoad(firstGuest, api, 1)

  provideFocusedHostEnvironmentId(() => wslEnv)
  setUserActivation(true)
  setHosts([[wslEnv, 'live', 2]], {
    startupWorktreeRefreshCompleted: true,
    runtimeEnvironmentCatalogSettled: true,
    runtimeEnvironmentCatalogHydrated: true
  })
  const secondGuest = await waitForGuest(container, firstGuest)
  expect(api.mintGrant.mock.calls[1]?.[0]?.wake).toBe(false)

  finishLoad(secondGuest, grantUrlFor(2))
  fireEvent.click(screen.getByRole('button', { name: 'Reload preview' }))
  await waitFor(() => expect(api.mintGrant).toHaveBeenCalledTimes(3))
  expect(api.mintGrant.mock.calls[2]?.[0]?.wake).toBe(true)
})

it('refreshes the contact baseline on ordinary reload so a genuine file error after reconnect does not spuriously remint', async () => {
  const api = stubApi()
  seedWorktree('wt-reload-baseline', 'env-6', 'offline')
  const { container } = renderRemote('ordinary-reload-baseline', 'wt-reload-baseline', 'env-6')
  const firstGuest = await waitForGuest(container)
  failLoad(firstGuest, api, 1)

  setHosts([['env-6', 'live', 2]])
  const secondGuest = await waitForGuest(container, firstGuest)
  const { reload } = finishLoad(secondGuest, grantUrlFor(2))
  api.telemetryTrack.mockClear()

  setHosts([['env-6', 'offline', 2]])
  setHosts([['env-6', 'live', 3]])
  fireEvent.click(screen.getByRole('button', { name: 'Reload preview' }))
  expect(reload).toHaveBeenCalledTimes(1)

  failLoad(secondGuest, api, 2)
  expect(container.querySelector('webview')).toBe(secondGuest)
  expect(api.mintGrant).toHaveBeenCalledTimes(2)
  expect(api.revokeGrant).not.toHaveBeenCalledWith(grantIdFor(2))
  expect(api.telemetryTrack).not.toHaveBeenCalled()
})

it('does not record recovery ok when did-stop-loading precedes loadFailure on HTTP 404, and scopes pending telemetry to the document', async () => {
  const api = stubApi()
  useAppStore.setState({
    startupWorktreeRefreshCompleted: true,
    runtimeEnvironmentCatalogSettled: true,
    runtimeEnvironmentCatalogHydrated: true,
    worktreesByRepo: {
      repo: [
        makeRemoteWorktree('wt-telemetry', 'env-7'),
        makeRemoteWorktree('wt-other', 'env-8', '/repo-other')
      ]
    },
    runtimeStatusByEnvironmentId: statusMap(['env-7', 'connecting', 1], ['env-8', 'live', 1])
  })

  const view = renderRemote('telemetry-accuracy', 'wt-telemetry', 'env-7', {
    filePath: '/repo/docs/missing.html',
    relativePath: 'docs/missing.html'
  })
  setHosts([
    ['env-7', 'live', 2],
    ['env-8', 'live', 1]
  ])

  const guest = await waitForGuest(view.container)
  failLoad(guest, api, 1, 'docs/missing.html', true)
  expect(api.telemetryTrack).not.toHaveBeenCalledWith('remote_outcome_observed', {
    key: 'doc_preview_recover_ok'
  })
  expect(api.telemetryTrack).toHaveBeenCalledTimes(1)
  expect(api.telemetryTrack).toHaveBeenCalledWith('remote_outcome_observed', {
    key: 'doc_preview_recover_fail'
  })

  // Wait on doc A while env-7 is connecting, then switch to doc B on live env-8.
  api.telemetryTrack.mockClear()
  setHosts([
    ['env-7', 'connecting', 3],
    ['env-8', 'live', 1]
  ])
  const rerenderDoc = (
    wt: string,
    worktreeRoot: string,
    env: string,
    filePath: string,
    relativePath: string
  ) =>
    view.rerender(
      wrap(remoteEl('telemetry-accuracy', wt, env, { filePath, relativePath, worktreeRoot }))
    )
  rerenderDoc('wt-telemetry', '/repo', 'env-7', '/repo/docs/waiting-a.html', 'docs/waiting-a.html')
  rerenderDoc(
    'wt-other',
    '/repo-other',
    'env-8',
    '/repo-other/docs/ordinary-b.html',
    'docs/ordinary-b.html'
  )

  const docBGuest = await waitFor(() => {
    const webview = view.container.querySelector('webview')
    if (!webview?.getAttribute('src')?.endsWith('/docs/ordinary-b.html')) {
      throw new Error('Document B guest not attached')
    }
    return webview
  })
  finishLoad(docBGuest, docBGuest.getAttribute('src') ?? '')
  expect(api.telemetryTrack).not.toHaveBeenCalled()
})

it('releases and remints cached grant when request location changes under the same previewId', async () => {
  const api = stubApi()
  usedPreviewIds.add('grant-cache-mismatch')
  const locationA: DocPreviewGrantLocation = {
    owner: {
      kind: 'runtime',
      environmentId: 'env-a',
      worktreeSelector: 'wt-1',
      worktreeRoot: '/repo-a'
    },
    requestBase: '/repo-a',
    root: '/repo-a/docs',
    entryRelativePath: 'docs/index.html'
  }
  const locationB: DocPreviewGrantLocation = {
    ...locationA,
    owner: { ...locationA.owner, environmentId: 'env-b', worktreeRoot: '/repo-b' },
    requestBase: '/repo-b',
    root: '/repo-b/docs'
  }

  const first = await ensureDocPreviewGrant('grant-cache-mismatch', locationA)
  const reused = await ensureDocPreviewGrant('grant-cache-mismatch', {
    ...locationA,
    owner: { ...locationA.owner }
  })
  expect(reused).toBe(first)
  expect(api.mintGrant).toHaveBeenCalledTimes(1)

  const second = await ensureDocPreviewGrant('grant-cache-mismatch', locationB)
  expect(second.grantId).not.toBe(first.grantId)
  expect(api.mintGrant).toHaveBeenCalledTimes(2)
  await waitFor(() => expect(api.revokeGrant).toHaveBeenCalledWith(first.grantId))
})

it('mints wake false for unsettled startup relayed WSL restore even during active user gesture, while preserving wake after startup settles', async () => {
  const api = stubApi()
  const wslEnv = 'relayed-wsl:paired-1:wsl-unsettled'
  provideFocusedHostEnvironmentId(() => wslEnv)
  setUserActivation(true)
  seedWorktree('wt-wsl-unsettled', wslEnv, 'connecting', false)

  const { container } = renderRemote('wsl-unsettled-restore', 'wt-wsl-unsettled', wslEnv)
  const guest = await waitForGuest(container)
  expect(api.mintGrant.mock.calls[0]?.[0]?.wake).toBe(false)
  finishLoad(guest, grantUrlFor(1))

  // User-opened preview after startup settles preserves wake: true.
  act(() => {
    useAppStore.setState({
      startupWorktreeRefreshCompleted: true,
      runtimeEnvironmentCatalogSettled: true,
      runtimeEnvironmentCatalogHydrated: true
    })
  })
  const opened = renderRemote('wsl-settled-open', 'wt-wsl-unsettled', wslEnv)
  await waitForGuest(opened.container)
  expect(api.mintGrant.mock.calls[1]?.[0]?.wake).toBe(true)
})

it('preserves wake false on late catalog recovery after a failed initial list during active user gesture', async () => {
  const api = stubApi()
  const wslEnv = 'relayed-wsl:paired-1:wsl-late-catalog'
  seedColdFolder()
  const { container } = renderFolderPane(
    'failed-catalog-wsl',
    'folder:fw-late-wsl',
    '/srv/late-wsl/docs/index.html'
  )
  expect(container.querySelector('.animate-spin')).not.toBeNull()

  act(() => {
    useAppStore.setState({
      startupWorktreeRefreshCompleted: true,
      runtimeEnvironmentCatalogSettled: true,
      runtimeEnvironmentCatalogHydrated: false
    })
  })
  await waitFor(() => expect(container.querySelector('.animate-spin')).toBeNull())

  provideFocusedHostEnvironmentId(() => wslEnv)
  setUserActivation(true)
  setHosts([[wslEnv, 'live', 1]], {
    runtimeEnvironmentCatalogHydrated: true,
    folderWorkspaces: [
      makeFolderWorkspace({
        id: 'fw-late-wsl',
        folderPath: '/srv/late-wsl',
        executionHostId: `runtime:${wslEnv}`
      })
    ]
  })
  const guest = await waitForGuest(container)
  expect(guest.getAttribute('src')).toBe(grantUrlFor(1))
  expect(api.mintGrant.mock.calls[0]?.[0]?.wake).toBe(false)
})

it('discards pending recovery telemetry when the same document is reassigned to another runtime host or loses remote ownership', async () => {
  const api = stubApi()
  useAppStore.setState({
    startupWorktreeRefreshCompleted: true,
    runtimeEnvironmentCatalogSettled: true,
    runtimeEnvironmentCatalogHydrated: true,
    worktreesByRepo: { repo: [makeRemoteWorktree('wt-owner', 'env-a')] },
    runtimeStatusByEnvironmentId: statusMap(['env-a', 'connecting', 1], ['env-b', 'live', 1])
  })

  const view = renderRemote('owner-reassign', 'wt-owner', 'env-a')
  expect(view.container.querySelector('webview')).toBeNull()
  expect(api.mintGrant).not.toHaveBeenCalled()

  // Reassign the same (worktreeId, filePath) from connecting env-a to live env-b.
  act(() => {
    useAppStore.setState({ worktreesByRepo: { repo: [makeRemoteWorktree('wt-owner', 'env-b')] } })
  })
  view.rerender(wrap(remoteEl('owner-reassign', 'wt-owner', 'env-b')))
  const guestB = await waitForGuest(view.container)
  finishLoad(guestB, grantUrlFor(1))
  expect(api.telemetryTrack).not.toHaveBeenCalled()

  // Wait on connecting env-a on a second preview, then lose remote ownership -> must not emit recover_fail.
  const view2 = renderRemote('owner-lost', 'wt-lost', 'env-a')
  expect(view2.container.querySelector('webview')).toBeNull()
  view2.rerender(wrap(remoteEl('owner-lost', 'wt-lost', null)))
  await waitFor(() => expect(view2.container.querySelector('.animate-spin')).toBeNull())
  expect(api.telemetryTrack).not.toHaveBeenCalled()
})

it('does not cover a healthy preview with unavailable when navigating to a missing sibling 404', async () => {
  const api = stubApi()
  seedWorktree('wt-sibling', 'env-sibling', 'live')
  const { container } = renderRemote('sibling-404', 'wt-sibling', 'env-sibling')
  const guest = await waitForGuest(container)
  finishLoad(guest, grantUrlFor(1, 'docs/index.html'), 200)
  expect(screen.queryByText('Preview unavailable')).toBeNull()

  const siblingUrl = grantUrlFor(1, 'docs/missing-sibling.html')
  act(() => {
    dispatchNavStart(guest, siblingUrl)
    dispatchHttp(guest, siblingUrl, 404)
    api.emitFailure({
      grantId: grantIdFor(1),
      relativePath: 'docs/missing-sibling.html',
      reason: 'unreadable'
    })
    guest.dispatchEvent(new Event('did-stop-loading'))
  })
  expect(screen.queryByText('Preview unavailable')).toBeNull()
  expect(container.querySelector('webview')).toBe(guest)
  expect(api.mintGrant).toHaveBeenCalledTimes(1)
})

it('releases the stale grant immediately when owner switches to a connecting host', async () => {
  const api = stubApi()
  seedWorktree('wt-stale', 'env-a', 'live')
  setHosts([
    ['env-a', 'live', 1],
    ['env-b', 'connecting', 1]
  ])

  const view = renderRemote('stale-grant-wait', 'wt-stale', 'env-a')
  const guest = await waitForGuest(view.container)
  finishLoad(guest, grantUrlFor(1))

  act(() => {
    useAppStore.setState({ worktreesByRepo: { repo: [makeRemoteWorktree('wt-stale', 'env-b')] } })
  })
  view.rerender(wrap(remoteEl('stale-grant-wait', 'wt-stale', 'env-b')))
  expect(view.container.querySelector('webview')).toBeNull()
  expect(api.mintGrant).toHaveBeenCalledTimes(1)
  await waitFor(() => expect(api.revokeGrant).toHaveBeenCalledWith(grantIdFor(1)))
})

it('releases the stale grant immediately when worktree root becomes unresolvable', async () => {
  const api = stubApi()
  seedWorktree('wt-unresolvable', 'env-a', 'live')
  const view = renderRemote('stale-grant-null', 'wt-unresolvable', 'env-a')
  finishLoad(await waitForGuest(view.container), grantUrlFor(1))
  act(() => useAppStore.setState({ worktreesByRepo: {} }))
  view.rerender(wrap(remoteEl('stale-grant-null', 'wt-unresolvable', null, { worktreeRoot: null })))
  await waitFor(() => expect(api.revokeGrant).toHaveBeenCalledWith(grantIdFor(1)))
})

it('clears a pending entry recovery episode when a sibling navigation starts before stop', async () => {
  const api = stubApi()
  seedWorktree('wt-sib-rec', 'env-sib-rec', 'connecting')
  const { container } = renderRemote('sibling-clears-pending', 'wt-sib-rec', 'env-sib-rec')
  expect(container.querySelector('webview')).toBeNull()

  setHosts([['env-sib-rec', 'live', 2]])
  const guest = await waitForGuest(container)
  const entryUrl = grantUrlFor(1, 'docs/index.html')
  const siblingUrl = grantUrlFor(1, 'docs/other.html')
  Object.assign(guest, {
    canGoBack: () => false,
    canGoForward: () => false,
    getURL: () => siblingUrl
  })

  act(() => {
    dispatchNavStart(guest, entryUrl)
    dispatchNavStart(guest, siblingUrl)
    dispatchHttp(guest, siblingUrl, 404)
    guest.dispatchEvent(new Event('did-stop-loading'))
  })
  expect(screen.queryByText('Preview unavailable')).toBeNull()
  expect(api.telemetryTrack).not.toHaveBeenCalled()
})

it('requires a valid matching orca-preview grant host and path in isEntryDocPreviewUrl', () => {
  const entry = grantUrlFor(1, 'docs/index.html')
  expect(isEntryDocPreviewUrl(`${entry}?v=1#top`, entry)).toBe(true)
  expect(isEntryDocPreviewUrl('orca-preview://bad-grant/docs/index.html', entry)).toBe(false)
  expect(isEntryDocPreviewUrl(grantUrlFor(2, 'docs/index.html'), entry)).toBe(false)
  expect(isEntryDocPreviewUrl('https://bad-grant/docs/index.html', entry)).toBe(false)
  expect(isEntryDocPreviewUrl('not a url', 'not a url')).toBe(false)
})

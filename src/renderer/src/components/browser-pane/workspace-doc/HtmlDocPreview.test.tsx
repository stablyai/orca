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

const LIVE_RUNTIME_STATUS: RuntimeStatus = {
  runtimeId: 'runtime-1',
  rendererGraphEpoch: 0,
  graphStatus: 'ready',
  authoritativeWindowId: null,
  liveTabCount: 0,
  liveLeafCount: 0
}

function makeHostStatus(
  environmentId: string,
  kind: 'live' | 'connecting' | 'offline',
  hostContactEpoch = 1
): RuntimeEnvironmentStatus {
  const status = kind === 'live' ? LIVE_RUNTIME_STATUS : null
  const verification =
    kind === 'live' ? 'verified' : kind === 'connecting' ? 'checking' : 'unavailable'
  const transport =
    kind === 'live' ? 'ready' : kind === 'connecting' ? 'connecting' : 'disconnected'
  return {
    status,
    checkedAt: hostContactEpoch * 1000,
    connectionGeneration: 1,
    hostContactEpoch,
    snapshot: {
      environmentId,
      pairingRevision: 1,
      sequence: hostContactEpoch,
      checkedAt: hostContactEpoch * 1000,
      status,
      verification,
      transport
    }
  }
}

function stubDocPreviewApi() {
  let reportFailure = (_failure: DocPreviewFailure): void => {}
  let nextGrantIndex = 0
  const mintGrant = vi.fn(async (request: DocPreviewGrantRequest) => {
    nextGrantIndex += 1
    const grantId = `${String(nextGrantIndex).padStart(2, '0')}${'b'.repeat(30)}`
    return { grantId, url: `orca-preview://${grantId}/${request.entryRelativePath}` }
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
      onLoadFailure: (callback: typeof reportFailure) => {
        reportFailure = callback
        return () => {}
      }
    }
  })
  return {
    mintGrant,
    revokeGrant,
    telemetryTrack,
    emitFailure: (failure: DocPreviewFailure) => reportFailure(failure)
  }
}

function seedRemoteWorktree(args: {
  worktreeId: string
  environmentId: string
  statusKind?: 'live' | 'connecting' | 'offline'
  epoch?: number
  startupSettled?: boolean
}) {
  const settled = args.startupSettled ?? true
  useAppStore.setState({
    startupWorktreeRefreshCompleted: settled,
    runtimeEnvironmentCatalogSettled: settled,
    runtimeEnvironmentCatalogHydrated: settled,
    worktreesByRepo: {
      repo: [
        makeWorktree({
          id: args.worktreeId,
          repoId: 'repo',
          path: '/repo',
          hostId: `runtime:${args.environmentId}`,
          runtimeOwnerEnvironmentId: args.environmentId
        })
      ]
    },
    runtimeStatusByEnvironmentId: args.statusKind
      ? new Map([
          [args.environmentId, makeHostStatus(args.environmentId, args.statusKind, args.epoch ?? 1)]
        ])
      : new Map()
  })
}

function setSingleHostStatus(
  environmentId: string,
  kind: 'live' | 'connecting' | 'offline',
  epoch: number,
  extra?: Partial<ReturnType<typeof useAppStore.getState>>
) {
  act(() => {
    useAppStore.setState({
      ...extra,
      runtimeStatusByEnvironmentId: new Map([
        [environmentId, makeHostStatus(environmentId, kind, epoch)]
      ])
    })
  })
}

function makeDocBrowserPage(args: {
  id: string
  worktreeId: string
  filePath: string
}): BrowserPage {
  return {
    id: args.id,
    workspaceId: 'browser',
    worktreeId: args.worktreeId,
    url: '',
    title: 'index.html',
    loading: false,
    faviconUrl: null,
    canGoBack: false,
    canGoForward: false,
    loadError: null,
    createdAt: 1,
    docLocation: { kind: 'workspace-doc', worktreeId: args.worktreeId, filePath: args.filePath }
  }
}

function renderPreview(props: {
  previewId: string
  filePath?: string
  relativePath?: string
  worktreeId?: string
  worktreeRoot: string | null
  runtimeEnvironmentId?: string | null
  onRender?: () => void
}) {
  usedPreviewIds.add(props.previewId)
  const element = (
    <HtmlDocPreview
      previewId={props.previewId}
      browserWorkspaceId="browser"
      filePath={props.filePath ?? '/repo/docs/index.html'}
      relativePath={props.relativePath ?? 'docs/index.html'}
      worktreeId={props.worktreeId ?? 'wt'}
      worktreeRoot={props.worktreeRoot}
      hostLabel={null}
      runtimeEnvironmentId={props.runtimeEnvironmentId ?? null}
      chromeShortcutScope="focused"
    />
  )
  return render(
    <TooltipProvider>
      <ConfirmationDialogProvider>
        {props.onRender ? (
          <Profiler id={props.previewId} onRender={() => props.onRender?.()}>
            {element}
          </Profiler>
        ) : (
          element
        )}
      </ConfirmationDialogProvider>
    </TooltipProvider>
  )
}

function renderWorkspaceDocPane(page: BrowserPage) {
  usedPreviewIds.add(page.id)
  return render(
    <TooltipProvider>
      <ConfirmationDialogProvider>
        <WorkspaceDocPagePane page={page} isActive chromeShortcutScope="focused" />
      </ConfirmationDialogProvider>
    </TooltipProvider>
  )
}

function attachWebviewStubs(guest: Element, url: string) {
  const reload = vi.fn()
  Object.assign(guest, {
    canGoBack: () => false,
    canGoForward: () => false,
    getURL: () => url,
    reload
  })
  return { reload }
}

function dispatchMainFrameHttpNavigation(guest: Element, url: string, httpResponseCode: number) {
  guest.dispatchEvent(
    Object.assign(new Event('did-frame-navigate'), {
      url,
      httpResponseCode,
      httpStatusText: httpResponseCode === 200 ? 'OK' : 'Not Found',
      isMainFrame: true,
      frameProcessId: 1,
      frameRoutingId: 1
    })
  )
}

function waitForGuest(container: HTMLElement, exclude?: Element | null) {
  return waitFor(() => {
    const webview = container.querySelector('webview')
    if (!webview || (exclude && webview === exclude)) {
      throw new Error('Expected preview guest webview to attach')
    }
    return webview
  })
}

function setUserActivation(isActive: boolean) {
  Object.defineProperty(navigator, 'userActivation', {
    configurable: true,
    value: { isActive, hasBeenActive: isActive }
  })
}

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
    browser: {
      setAnnotationViewportBridge: async () => true,
      onGrabModeToggle: () => () => {},
      onGrabActionShortcut: () => () => {}
    },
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
  seedRemoteWorktree({ worktreeId: 'wt', environmentId: 'env' })
  const { container } = renderPreview({
    previewId: 'page',
    worktreeId: 'wt',
    worktreeRoot: '/repo'
  })
  const guest = await waitForGuest(container)
  let guestUrl = `orca-preview://${GRANT_ID}/docs/report.html`
  Object.assign(guest, { canGoBack: () => true, canGoForward: () => false, getURL: () => guestUrl })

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

it('waits during cold-start folder catalog hydration via WorkspaceDocPagePane, then loads automatically', async () => {
  const api = stubDocPreviewApi()
  useAppStore.setState({
    startupWorktreeRefreshCompleted: false,
    runtimeEnvironmentCatalogSettled: false,
    runtimeEnvironmentCatalogHydrated: false,
    folderWorkspaces: [],
    runtimeStatusByEnvironmentId: new Map([['env-1', makeHostStatus('env-1', 'live', 1)]])
  })

  const { container } = renderWorkspaceDocPane(
    makeDocBrowserPage({
      id: 'cold-folder-unhydrated',
      worktreeId: 'folder:fw-remote',
      filePath: '/srv/bots/group/docs/index.html'
    })
  )

  expect(container.querySelector('webview')).toBeNull()
  expect(container.querySelector('.animate-spin')).not.toBeNull()
  expect(api.mintGrant).not.toHaveBeenCalled()

  // Host was already live; flip only startup hydration + folder catalog publication.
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
  const grantUrl = `orca-preview://01${'b'.repeat(30)}/docs/index.html`
  expect(guest.getAttribute('src')).toBe(grantUrl)
  expect(api.mintGrant.mock.calls[0]?.[0]?.wake).toBe(false)

  attachWebviewStubs(guest, grantUrl)
  act(() => {
    dispatchMainFrameHttpNavigation(guest, grantUrl, 200)
    guest.dispatchEvent(new Event('did-stop-loading'))
  })

  expect(api.telemetryTrack).toHaveBeenCalledWith('remote_outcome_observed', {
    key: 'doc_preview_recover_ok'
  })
})

it('waits while paired host is connecting after startup settles, then loads once live', async () => {
  const api = stubDocPreviewApi()
  // Startup hydration is already settled; isolate only connecting -> live.
  seedRemoteWorktree({
    worktreeId: 'wt-connecting',
    environmentId: 'env-2',
    statusKind: 'connecting'
  })

  const { container } = renderPreview({
    previewId: 'cold-connecting',
    worktreeId: 'wt-connecting',
    worktreeRoot: '/repo',
    runtimeEnvironmentId: 'env-2'
  })

  expect(container.querySelector('webview')).toBeNull()
  expect(api.mintGrant).not.toHaveBeenCalled()

  setSingleHostStatus('env-2', 'live', 2)

  const guest = await waitForGuest(container)
  const grantUrl = `orca-preview://01${'b'.repeat(30)}/docs/index.html`
  expect(guest.getAttribute('src')).toBe(grantUrl)

  attachWebviewStubs(guest, grantUrl)
  act(() => {
    dispatchMainFrameHttpNavigation(guest, grantUrl, 200)
    guest.dispatchEvent(new Event('did-stop-loading'))
  })

  expect(api.telemetryTrack).toHaveBeenCalledWith('remote_outcome_observed', {
    key: 'doc_preview_recover_ok'
  })
})

it('ends the cold-start wait when catalog settles after a failed list, and recovers on late metadata', async () => {
  const api = stubDocPreviewApi()
  useAppStore.setState({
    startupWorktreeRefreshCompleted: false,
    runtimeEnvironmentCatalogSettled: false,
    runtimeEnvironmentCatalogHydrated: false,
    folderWorkspaces: [],
    runtimeStatusByEnvironmentId: new Map()
  })

  const { container } = renderWorkspaceDocPane(
    makeDocBrowserPage({
      id: 'failed-catalog-settled',
      worktreeId: 'folder:fw-catalog-fail',
      filePath: '/srv/late/docs/index.html'
    })
  )

  expect(container.querySelector('.animate-spin')).not.toBeNull()
  expect(api.mintGrant).not.toHaveBeenCalled()

  // Initial catalog list rejects: runtimeEnvironmentCatalogSettled flips true while Hydrated stays false.
  act(() => {
    useAppStore.setState({
      startupWorktreeRefreshCompleted: true,
      runtimeEnvironmentCatalogSettled: true,
      runtimeEnvironmentCatalogHydrated: false
    })
  })

  // Exits the spinner without emitting a false remote failure for an unresolved owner.
  await waitFor(() => {
    expect(container.querySelector('.animate-spin')).toBeNull()
  })
  expect(api.telemetryTrack).not.toHaveBeenCalled()

  // Late folder metadata + live host arrival still recovers automatically.
  act(() => {
    useAppStore.setState({
      runtimeEnvironmentCatalogHydrated: true,
      folderWorkspaces: [
        makeFolderWorkspace({
          id: 'fw-catalog-fail',
          folderPath: '/srv/late',
          executionHostId: 'runtime:env-late'
        })
      ],
      runtimeStatusByEnvironmentId: new Map([['env-late', makeHostStatus('env-late', 'live', 1)]])
    })
  })

  const guest = await waitForGuest(container)
  expect(guest.getAttribute('src')).toBe(`orca-preview://01${'b'.repeat(30)}/docs/index.html`)
})

it('lets explicit manual Refresh bypass a passive host wait without forcing wake on another host', async () => {
  const api = stubDocPreviewApi()
  const relayedWslEnvId = 'relayed-wsl:paired-1:wsl-attached'
  // Focused workspace is on a different host, so hasRecentUserGestureFor(relayedWslEnvId) is false.
  provideFocusedHostEnvironmentId(() => 'other-focused-env')
  setUserActivation(true)
  seedRemoteWorktree({
    worktreeId: 'wt-attached-wsl',
    environmentId: relayedWslEnvId,
    statusKind: 'connecting'
  })

  const { container } = renderPreview({
    previewId: 'manual-refresh-bypass',
    worktreeId: 'wt-attached-wsl',
    worktreeRoot: '/repo',
    runtimeEnvironmentId: relayedWslEnvId
  })

  expect(container.querySelector('webview')).toBeNull()
  expect(api.mintGrant).not.toHaveBeenCalled()

  fireEvent.click(screen.getByRole('button', { name: 'Reload preview' }))

  const guest = await waitForGuest(container)
  expect(guest.getAttribute('src')).toBe(`orca-preview://01${'b'.repeat(30)}/docs/index.html`)
  expect(api.mintGrant.mock.calls[0]?.[0]?.wake).toBe(false)
})

it('recovers an offline preview on reconnect and retains zero host-status churn once loaded', async () => {
  const api = stubDocPreviewApi()
  seedRemoteWorktree({ worktreeId: 'wt-offline', environmentId: 'env-3', statusKind: 'offline' })

  let renderCount = 0
  const { container } = renderPreview({
    previewId: 'offline-recover',
    worktreeId: 'wt-offline',
    worktreeRoot: '/repo',
    runtimeEnvironmentId: 'env-3',
    onRender: () => {
      renderCount += 1
    }
  })

  const firstGuest = await waitForGuest(container)
  const firstGrantId = `01${'b'.repeat(30)}`
  const firstUrl = `orca-preview://${firstGrantId}/docs/index.html`
  attachWebviewStubs(firstGuest, firstUrl)
  act(() => {
    dispatchMainFrameHttpNavigation(firstGuest, firstUrl, 404)
    api.emitFailure({
      grantId: firstGrantId,
      relativePath: 'docs/index.html',
      reason: 'unreadable'
    })
    firstGuest.dispatchEvent(new Event('did-stop-loading'))
  })

  expect(container.querySelector('.animate-spin')).toBeNull()
  expect(api.telemetryTrack).not.toHaveBeenCalled()

  setSingleHostStatus('env-3', 'live', 2)
  const secondGuest = await waitForGuest(container, firstGuest)
  expect(api.revokeGrant).toHaveBeenCalledWith(firstGrantId)

  const secondUrl = `orca-preview://02${'b'.repeat(30)}/docs/index.html`
  const { reload } = attachWebviewStubs(secondGuest, secondUrl)
  act(() => {
    dispatchMainFrameHttpNavigation(secondGuest, secondUrl, 200)
    secondGuest.dispatchEvent(new Event('did-stop-loading'))
  })

  expect(api.telemetryTrack).toHaveBeenCalledWith('remote_outcome_observed', {
    key: 'doc_preview_recover_ok'
  })

  // Settled loaded preview: disconnect + reconnect keeps the identical DOM guest with zero readiness churn.
  renderCount = 0
  const keyBuildSpy = vi.spyOn(docPreviewGrants, 'docPreviewGrantRequestKey')
  setSingleHostStatus('env-3', 'offline', 2)
  setSingleHostStatus('env-3', 'live', 3)

  expect(container.querySelector('webview')).toBe(secondGuest)
  expect(renderCount).toBe(0)
  expect(keyBuildSpy).not.toHaveBeenCalled()
  expect(reload).not.toHaveBeenCalled()
  expect(api.mintGrant).toHaveBeenCalledTimes(2)
})

it('recovers immediately when host connects while a pre-connect read failure is still in flight', async () => {
  const api = stubDocPreviewApi()
  seedRemoteWorktree({ worktreeId: 'wt-inflight', environmentId: 'env-4', statusKind: 'offline' })

  const { container } = renderPreview({
    previewId: 'inflight-race',
    worktreeId: 'wt-inflight',
    worktreeRoot: '/repo',
    runtimeEnvironmentId: 'env-4'
  })

  const firstGuest = await waitForGuest(container)
  const firstGrantId = `01${'b'.repeat(30)}`
  const firstUrl = `orca-preview://${firstGrantId}/docs/index.html`
  attachWebviewStubs(firstGuest, firstUrl)

  // Host finishes connecting before the pre-connect read failure lands.
  setSingleHostStatus('env-4', 'live', 2)
  act(() => {
    dispatchMainFrameHttpNavigation(firstGuest, firstUrl, 404)
    api.emitFailure({
      grantId: firstGrantId,
      relativePath: 'docs/index.html',
      reason: 'unreadable'
    })
    firstGuest.dispatchEvent(new Event('did-stop-loading'))
  })

  const recoveredGuest = await waitForGuest(container, firstGuest)
  expect(recoveredGuest.getAttribute('src')).toBe(
    `orca-preview://02${'b'.repeat(30)}/docs/index.html`
  )
  expect(api.revokeGrant).toHaveBeenCalledWith(firstGrantId)
})

it('keeps wake false on automatic relayed WSL recovery even during active user gesture on the same host', async () => {
  const api = stubDocPreviewApi()
  const relayedWslEnvId = 'relayed-wsl:paired-1:wsl-1'
  seedRemoteWorktree({
    worktreeId: 'wt-wsl',
    environmentId: relayedWslEnvId,
    startupSettled: false
  })

  const { container } = renderPreview({
    previewId: 'relayed-wsl-passive',
    worktreeId: 'wt-wsl',
    worktreeRoot: '/repo',
    runtimeEnvironmentId: relayedWslEnvId
  })

  const firstGuest = await waitForGuest(container)
  expect(api.mintGrant.mock.calls[0]?.[0]?.wake).toBe(false)

  const firstGrantId = `01${'b'.repeat(30)}`
  const firstUrl = `orca-preview://${firstGrantId}/docs/index.html`
  attachWebviewStubs(firstGuest, firstUrl)
  act(() => {
    dispatchMainFrameHttpNavigation(firstGuest, firstUrl, 404)
    api.emitFailure({
      grantId: firstGrantId,
      relativePath: 'docs/index.html',
      reason: 'unreadable'
    })
    firstGuest.dispatchEvent(new Event('did-stop-loading'))
  })

  // Unrelated typing/clicking on the same focused relayed WSL host must NOT leak wake: true into automatic recovery.
  provideFocusedHostEnvironmentId(() => relayedWslEnvId)
  setUserActivation(true)
  setSingleHostStatus(relayedWslEnvId, 'live', 2, {
    startupWorktreeRefreshCompleted: true,
    runtimeEnvironmentCatalogSettled: true,
    runtimeEnvironmentCatalogHydrated: true
  })

  const secondGuest = await waitForGuest(container, firstGuest)
  expect(api.mintGrant.mock.calls[1]?.[0]?.wake).toBe(false)

  // Explicit manual Refresh on the focused relayed WSL host still preserves gesture-backed wake: true.
  const secondUrl = `orca-preview://02${'b'.repeat(30)}/docs/index.html`
  attachWebviewStubs(secondGuest, secondUrl)
  act(() => {
    dispatchMainFrameHttpNavigation(secondGuest, secondUrl, 200)
    secondGuest.dispatchEvent(new Event('did-stop-loading'))
  })
  fireEvent.click(screen.getByRole('button', { name: 'Reload preview' }))

  await waitFor(() => {
    expect(api.mintGrant).toHaveBeenCalledTimes(3)
  })
  expect(api.mintGrant.mock.calls[2]?.[0]?.wake).toBe(true)
})

it('refreshes the contact baseline on ordinary reload so a genuine file error after reconnect does not spuriously remint', async () => {
  const api = stubDocPreviewApi()
  seedRemoteWorktree({
    worktreeId: 'wt-reload-baseline',
    environmentId: 'env-6',
    statusKind: 'offline'
  })

  const { container } = renderPreview({
    previewId: 'ordinary-reload-baseline',
    worktreeId: 'wt-reload-baseline',
    worktreeRoot: '/repo',
    runtimeEnvironmentId: 'env-6'
  })

  // Start offline at epoch 1 -> fail -> recover at epoch 2.
  const firstGuest = await waitForGuest(container)
  const firstGrantId = `01${'b'.repeat(30)}`
  const firstUrl = `orca-preview://${firstGrantId}/docs/index.html`
  attachWebviewStubs(firstGuest, firstUrl)
  act(() => {
    dispatchMainFrameHttpNavigation(firstGuest, firstUrl, 404)
    api.emitFailure({
      grantId: firstGrantId,
      relativePath: 'docs/index.html',
      reason: 'unreadable'
    })
    firstGuest.dispatchEvent(new Event('did-stop-loading'))
  })

  setSingleHostStatus('env-6', 'live', 2)
  const secondGuest = await waitForGuest(container, firstGuest)
  const secondGrantId = `02${'b'.repeat(30)}`
  const secondUrl = `orca-preview://${secondGrantId}/docs/index.html`
  const { reload } = attachWebviewStubs(secondGuest, secondUrl)
  act(() => {
    dispatchMainFrameHttpNavigation(secondGuest, secondUrl, 200)
    secondGuest.dispatchEvent(new Event('did-stop-loading'))
  })
  api.telemetryTrack.mockClear()

  // Disconnect and reconnect to epoch 3 while loaded.
  setSingleHostStatus('env-6', 'offline', 2)
  setSingleHostStatus('env-6', 'live', 3)

  // File is now removed; ordinary Refresh reuses the webview and updates its contact baseline to epoch 3.
  fireEvent.click(screen.getByRole('button', { name: 'Reload preview' }))
  expect(reload).toHaveBeenCalledTimes(1)

  act(() => {
    dispatchMainFrameHttpNavigation(secondGuest, secondUrl, 404)
    api.emitFailure({
      grantId: secondGrantId,
      relativePath: 'docs/index.html',
      reason: 'unreadable'
    })
    secondGuest.dispatchEvent(new Event('did-stop-loading'))
  })

  expect(container.querySelector('webview')).toBe(secondGuest)
  expect(api.mintGrant).toHaveBeenCalledTimes(2)
  expect(api.revokeGrant).not.toHaveBeenCalledWith(secondGrantId)
  expect(api.telemetryTrack).not.toHaveBeenCalled()
})

it('does not record recovery ok when did-stop-loading precedes loadFailure on HTTP 404, and scopes pending telemetry to the document', async () => {
  const api = stubDocPreviewApi()
  useAppStore.setState({
    startupWorktreeRefreshCompleted: true,
    runtimeEnvironmentCatalogSettled: true,
    runtimeEnvironmentCatalogHydrated: true,
    worktreesByRepo: {
      repo: [
        makeWorktree({
          id: 'wt-telemetry',
          repoId: 'repo',
          path: '/repo',
          hostId: 'runtime:env-7',
          runtimeOwnerEnvironmentId: 'env-7'
        }),
        makeWorktree({
          id: 'wt-other',
          repoId: 'repo',
          path: '/repo-other',
          hostId: 'runtime:env-8',
          runtimeOwnerEnvironmentId: 'env-8'
        })
      ]
    },
    runtimeStatusByEnvironmentId: new Map([
      ['env-7', makeHostStatus('env-7', 'connecting', 1)],
      ['env-8', makeHostStatus('env-8', 'live', 1)]
    ])
  })

  const view = renderPreview({
    previewId: 'telemetry-accuracy',
    worktreeId: 'wt-telemetry',
    worktreeRoot: '/repo',
    runtimeEnvironmentId: 'env-7',
    filePath: '/repo/docs/missing.html',
    relativePath: 'docs/missing.html'
  })

  act(() => {
    useAppStore.setState({
      runtimeStatusByEnvironmentId: new Map([
        ['env-7', makeHostStatus('env-7', 'live', 2)],
        ['env-8', makeHostStatus('env-8', 'live', 1)]
      ])
    })
  })

  const guest = await waitForGuest(view.container)
  const grantId = `01${'b'.repeat(30)}`
  const missingUrl = `orca-preview://${grantId}/docs/missing.html`
  attachWebviewStubs(guest, missingUrl)

  // Main-frame HTTP 404 commits and did-stop-loading arrives BEFORE out-of-band loadFailure IPC.
  act(() => {
    dispatchMainFrameHttpNavigation(guest, missingUrl, 404)
    guest.dispatchEvent(new Event('did-stop-loading'))
    api.emitFailure({ grantId, relativePath: 'docs/missing.html', reason: 'unreadable' })
  })

  expect(api.telemetryTrack).not.toHaveBeenCalledWith('remote_outcome_observed', {
    key: 'doc_preview_recover_ok'
  })
  expect(api.telemetryTrack).toHaveBeenCalledTimes(1)
  expect(api.telemetryTrack).toHaveBeenCalledWith('remote_outcome_observed', {
    key: 'doc_preview_recover_fail'
  })

  // Wait on document A while env-7 is connecting, then switch to document B on live env-8.
  api.telemetryTrack.mockClear()
  act(() => {
    useAppStore.setState({
      runtimeStatusByEnvironmentId: new Map([
        ['env-7', makeHostStatus('env-7', 'connecting', 3)],
        ['env-8', makeHostStatus('env-8', 'live', 1)]
      ])
    })
  })
  const rerenderDoc = (props: {
    worktreeId: string
    worktreeRoot: string
    runtimeEnvironmentId: string
    filePath: string
    relativePath: string
  }) =>
    view.rerender(
      <TooltipProvider>
        <ConfirmationDialogProvider>
          <HtmlDocPreview
            previewId="telemetry-accuracy"
            browserWorkspaceId="browser"
            hostLabel={null}
            chromeShortcutScope="focused"
            {...props}
          />
        </ConfirmationDialogProvider>
      </TooltipProvider>
    )
  rerenderDoc({
    worktreeId: 'wt-telemetry',
    worktreeRoot: '/repo',
    runtimeEnvironmentId: 'env-7',
    filePath: '/repo/docs/waiting-a.html',
    relativePath: 'docs/waiting-a.html'
  })
  rerenderDoc({
    worktreeId: 'wt-other',
    worktreeRoot: '/repo-other',
    runtimeEnvironmentId: 'env-8',
    filePath: '/repo-other/docs/ordinary-b.html',
    relativePath: 'docs/ordinary-b.html'
  })

  const docBGuest = await waitFor(() => {
    const webview = view.container.querySelector('webview')
    if (!webview?.getAttribute('src')?.endsWith('/docs/ordinary-b.html')) {
      throw new Error('Document B guest not attached')
    }
    return webview
  })
  const docBUrl = docBGuest.getAttribute('src') ?? ''
  attachWebviewStubs(docBGuest, docBUrl)
  act(() => {
    dispatchMainFrameHttpNavigation(docBGuest, docBUrl, 200)
    docBGuest.dispatchEvent(new Event('did-stop-loading'))
  })

  expect(api.telemetryTrack).not.toHaveBeenCalled()
})

it('releases and remints cached grant when request location changes under the same previewId', async () => {
  const api = stubDocPreviewApi()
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
  await waitFor(() => {
    expect(api.revokeGrant).toHaveBeenCalledWith(first.grantId)
  })
})

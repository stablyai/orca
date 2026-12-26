// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { DocPreviewGrantRequest } from '../../../../../preload/api/document-preview/doc-preview-api'
import type { DocPreviewFailure } from '../../../../../shared/document-preview/doc-preview-scheme'
import type { RuntimeEnvironmentStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { TooltipProvider } from '@/components/ui/tooltip'
import {
  ensureDocPreviewGrant,
  releaseDocPreviewGrant,
  type DocPreviewGrantLocation
} from '@/lib/browser/documents/doc-preview-grants'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { HtmlDocPreview } from './HtmlDocPreview'

const openExternally = vi.hoisted(() => vi.fn())
vi.mock('./doc-preview-document-actions', () => ({
  openDocPreviewExternally: openExternally,
  openDocPreviewSource: vi.fn()
}))

const GRANT_ID = 'a'.repeat(32)
const initialStore = useAppStore.getState()
const usedPreviewIds = new Set<string>()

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
  if (kind === 'live') {
    return {
      status: LIVE_RUNTIME_STATUS,
      checkedAt: hostContactEpoch * 1000,
      connectionGeneration: 1,
      hostContactEpoch,
      snapshot: {
        environmentId,
        pairingRevision: 1,
        sequence: hostContactEpoch,
        checkedAt: hostContactEpoch * 1000,
        status: LIVE_RUNTIME_STATUS,
        verification: 'verified',
        transport: 'ready'
      }
    }
  }
  if (kind === 'connecting') {
    return {
      status: null,
      checkedAt: hostContactEpoch * 1000,
      connectionGeneration: 1,
      hostContactEpoch,
      snapshot: {
        environmentId,
        pairingRevision: 1,
        sequence: hostContactEpoch,
        checkedAt: hostContactEpoch * 1000,
        status: null,
        verification: 'checking',
        transport: 'connecting'
      }
    }
  }
  return {
    status: null,
    checkedAt: hostContactEpoch * 1000,
    connectionGeneration: 1,
    hostContactEpoch,
    snapshot: {
      environmentId,
      pairingRevision: 1,
      sequence: hostContactEpoch,
      checkedAt: hostContactEpoch * 1000,
      status: null,
      verification: 'unavailable',
      transport: 'disconnected'
    }
  }
}

function stubDocPreviewApi() {
  let reportFailure = (_failure: DocPreviewFailure): void => {}
  let nextGrantIndex = 0
  const mintGrant = vi.fn(async (request: DocPreviewGrantRequest) => {
    nextGrantIndex += 1
    const grantId = `${String(nextGrantIndex).padStart(2, '0')}${'b'.repeat(30)}`
    return {
      grantId,
      url: `orca-preview://${grantId}/${request.entryRelativePath}`
    }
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

function renderPreview(props: {
  previewId: string
  filePath?: string
  relativePath?: string
  worktreeId?: string
  worktreeRoot: string | null
  runtimeEnvironmentId?: string | null
  isActive?: boolean
}) {
  usedPreviewIds.add(props.previewId)
  return render(
    <TooltipProvider>
      <ConfirmationDialogProvider>
        <HtmlDocPreview
          previewId={props.previewId}
          browserWorkspaceId="browser"
          filePath={props.filePath ?? '/repo/docs/index.html'}
          relativePath={props.relativePath ?? 'docs/index.html'}
          worktreeId={props.worktreeId ?? 'wt'}
          worktreeRoot={props.worktreeRoot}
          hostLabel={null}
          runtimeEnvironmentId={props.runtimeEnvironmentId ?? null}
          isActive={props.isActive ?? true}
          chromeShortcutScope="focused"
        />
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

afterEach(() => {
  cleanup()
  for (const id of usedPreviewIds) {
    releaseDocPreviewGrant(id)
  }
  usedPreviewIds.clear()
  useAppStore.setState(initialStore, true)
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
  usedPreviewIds.add('page')
  useAppStore.setState({
    startupWorktreeRefreshCompleted: true,
    runtimeEnvironmentCatalogHydrated: true,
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

it('waits during cold-start metadata hydration without flashing unavailable, then loads automatically', async () => {
  const api = stubDocPreviewApi()
  useAppStore.setState({
    startupWorktreeRefreshCompleted: false,
    runtimeEnvironmentCatalogHydrated: false,
    worktreesByRepo: {},
    runtimeStatusByEnvironmentId: new Map()
  })

  const view = renderPreview({
    previewId: 'cold-unhydrated',
    worktreeId: 'wt-remote',
    worktreeRoot: null,
    runtimeEnvironmentId: null,
    filePath: '/remote/docs/index.html',
    relativePath: 'docs/index.html'
  })

  expect(screen.queryByText('Preview unavailable')).toBeNull()
  expect(api.mintGrant).not.toHaveBeenCalled()

  act(() => {
    useAppStore.setState({
      startupWorktreeRefreshCompleted: true,
      runtimeEnvironmentCatalogHydrated: true,
      worktreesByRepo: {
        repo: [
          makeWorktree({
            id: 'wt-remote',
            repoId: 'repo',
            path: '/remote',
            hostId: 'runtime:env-1',
            runtimeOwnerEnvironmentId: 'env-1'
          })
        ]
      },
      runtimeStatusByEnvironmentId: new Map([['env-1', makeHostStatus('env-1', 'live', 1)]])
    })
    view.rerender(
      <TooltipProvider>
        <ConfirmationDialogProvider>
          <HtmlDocPreview
            previewId="cold-unhydrated"
            browserWorkspaceId="browser"
            filePath="/remote/docs/index.html"
            relativePath="docs/index.html"
            worktreeId="wt-remote"
            worktreeRoot="/remote"
            hostLabel="omarchy"
            runtimeEnvironmentId="env-1"
            chromeShortcutScope="focused"
          />
        </ConfirmationDialogProvider>
      </TooltipProvider>
    )
  })

  const guest = await waitFor(() => {
    const webview = view.container.querySelector('webview')
    if (!webview) {
      throw new Error('Preview guest not attached after hydration')
    }
    return webview
  })
  expect(api.mintGrant).toHaveBeenCalledTimes(1)
  expect(screen.queryByText('Preview unavailable')).toBeNull()

  attachWebviewStubs(guest, `orca-preview://01${'b'.repeat(30)}/docs/index.html`)
  act(() => {
    guest.dispatchEvent(new Event('did-stop-loading'))
  })

  expect(api.telemetryTrack).toHaveBeenCalledWith('remote_outcome_observed', {
    key: 'doc_preview_recover_ok'
  })
})

it('waits while paired host is connecting with grant request present, then loads once live', async () => {
  const api = stubDocPreviewApi()
  useAppStore.setState({
    startupWorktreeRefreshCompleted: false,
    runtimeEnvironmentCatalogHydrated: false,
    worktreesByRepo: {
      repo: [
        makeWorktree({
          id: 'wt-connecting',
          repoId: 'repo',
          path: '/repo',
          hostId: 'runtime:env-2',
          runtimeOwnerEnvironmentId: 'env-2'
        })
      ]
    },
    runtimeStatusByEnvironmentId: new Map([['env-2', makeHostStatus('env-2', 'connecting', 1)]])
  })

  const { container } = renderPreview({
    previewId: 'cold-connecting',
    worktreeId: 'wt-connecting',
    worktreeRoot: '/repo',
    runtimeEnvironmentId: 'env-2'
  })

  expect(screen.queryByText('Preview unavailable')).toBeNull()
  expect(api.mintGrant).not.toHaveBeenCalled()

  act(() => {
    useAppStore.setState({
      startupWorktreeRefreshCompleted: true,
      runtimeEnvironmentCatalogHydrated: true,
      runtimeStatusByEnvironmentId: new Map([['env-2', makeHostStatus('env-2', 'live', 2)]])
    })
  })

  const guest = await waitFor(() => {
    const webview = container.querySelector('webview')
    if (!webview) {
      throw new Error('Preview guest not attached once host live')
    }
    return webview
  })
  expect(api.mintGrant).toHaveBeenCalledTimes(1)

  attachWebviewStubs(guest, `orca-preview://01${'b'.repeat(30)}/docs/index.html`)
  act(() => {
    guest.dispatchEvent(new Event('did-stop-loading'))
  })

  expect(api.telemetryTrack).toHaveBeenCalledTimes(1)
  expect(api.telemetryTrack).toHaveBeenCalledWith('remote_outcome_observed', {
    key: 'doc_preview_recover_ok'
  })
})

it('settles on unavailable when offline at startup, then auto-recovers when host reconnects', async () => {
  const api = stubDocPreviewApi()
  useAppStore.setState({
    startupWorktreeRefreshCompleted: true,
    runtimeEnvironmentCatalogHydrated: true,
    worktreesByRepo: {
      repo: [
        makeWorktree({
          id: 'wt-offline',
          repoId: 'repo',
          path: '/repo',
          hostId: 'runtime:env-3',
          runtimeOwnerEnvironmentId: 'env-3'
        })
      ]
    },
    runtimeStatusByEnvironmentId: new Map([['env-3', makeHostStatus('env-3', 'offline', 1)]])
  })

  const { container } = renderPreview({
    previewId: 'offline-recover',
    worktreeId: 'wt-offline',
    worktreeRoot: '/repo',
    runtimeEnvironmentId: 'env-3'
  })

  const firstGuest = await waitFor(() => {
    const webview = container.querySelector('webview')
    if (!webview) {
      throw new Error('Initial webview not attached')
    }
    return webview
  })
  const firstGrantId = `01${'b'.repeat(30)}`
  attachWebviewStubs(firstGuest, `orca-preview://${firstGrantId}/docs/index.html`)
  act(() => {
    api.emitFailure({
      grantId: firstGrantId,
      relativePath: 'docs/index.html',
      reason: 'unreadable'
    })
    firstGuest.dispatchEvent(new Event('did-stop-loading'))
  })

  expect(screen.getByText('Preview unavailable')).toBeTruthy()
  expect(api.telemetryTrack).not.toHaveBeenCalled()

  act(() => {
    useAppStore.setState({
      runtimeStatusByEnvironmentId: new Map([['env-3', makeHostStatus('env-3', 'live', 2)]])
    })
  })

  await waitFor(() => {
    expect(api.mintGrant).toHaveBeenCalledTimes(2)
  })
  expect(api.revokeGrant).toHaveBeenCalledWith(firstGrantId)

  const secondGuest = await waitFor(() => {
    const webview = container.querySelector('webview')
    if (!webview || webview === firstGuest) {
      throw new Error('Recovered webview not attached')
    }
    return webview
  })
  const secondGrantId = `02${'b'.repeat(30)}`
  attachWebviewStubs(secondGuest, `orca-preview://${secondGrantId}/docs/index.html`)
  act(() => {
    secondGuest.dispatchEvent(new Event('did-stop-loading'))
  })

  expect(screen.queryByText('Preview unavailable')).toBeNull()
  expect(api.telemetryTrack).toHaveBeenCalledTimes(1)
  expect(api.telemetryTrack).toHaveBeenCalledWith('remote_outcome_observed', {
    key: 'doc_preview_recover_ok'
  })
})

it('recovers immediately when host connects while a pre-connect read failure is still in flight', async () => {
  const api = stubDocPreviewApi()
  useAppStore.setState({
    startupWorktreeRefreshCompleted: true,
    runtimeEnvironmentCatalogHydrated: true,
    worktreesByRepo: {
      repo: [
        makeWorktree({
          id: 'wt-inflight',
          repoId: 'repo',
          path: '/repo',
          hostId: 'runtime:env-4',
          runtimeOwnerEnvironmentId: 'env-4'
        })
      ]
    },
    runtimeStatusByEnvironmentId: new Map([['env-4', makeHostStatus('env-4', 'offline', 1)]])
  })

  const { container } = renderPreview({
    previewId: 'inflight-race',
    worktreeId: 'wt-inflight',
    worktreeRoot: '/repo',
    runtimeEnvironmentId: 'env-4'
  })

  const firstGuest = await waitFor(() => {
    const webview = container.querySelector('webview')
    if (!webview) {
      throw new Error('Initial webview not attached')
    }
    return webview
  })
  const firstGrantId = `01${'b'.repeat(30)}`
  attachWebviewStubs(firstGuest, `orca-preview://${firstGrantId}/docs/index.html`)

  // Host finishes connecting before the pre-connect read failure arrives.
  act(() => {
    useAppStore.setState({
      runtimeStatusByEnvironmentId: new Map([['env-4', makeHostStatus('env-4', 'live', 2)]])
    })
  })
  expect(api.mintGrant).toHaveBeenCalledTimes(1)

  // Stale in-flight failure lands after host is already live.
  act(() => {
    api.emitFailure({
      grantId: firstGrantId,
      relativePath: 'docs/index.html',
      reason: 'unreadable'
    })
    firstGuest.dispatchEvent(new Event('did-stop-loading'))
  })

  await waitFor(() => {
    expect(api.mintGrant).toHaveBeenCalledTimes(2)
  })
  expect(api.revokeGrant).toHaveBeenCalledWith(firstGrantId)
})

it('never remints or reloads an already-loaded preview across transient disconnect and reconnect', async () => {
  const api = stubDocPreviewApi()
  useAppStore.setState({
    startupWorktreeRefreshCompleted: true,
    runtimeEnvironmentCatalogHydrated: true,
    worktreesByRepo: {
      repo: [
        makeWorktree({
          id: 'wt-loaded',
          repoId: 'repo',
          path: '/repo',
          hostId: 'runtime:env-5',
          runtimeOwnerEnvironmentId: 'env-5'
        })
      ]
    },
    runtimeStatusByEnvironmentId: new Map([['env-5', makeHostStatus('env-5', 'live', 1)]])
  })

  const { container } = renderPreview({
    previewId: 'loaded-stable',
    worktreeId: 'wt-loaded',
    worktreeRoot: '/repo',
    runtimeEnvironmentId: 'env-5'
  })

  const guest = await waitFor(() => {
    const webview = container.querySelector('webview')
    if (!webview) {
      throw new Error('Preview guest not attached')
    }
    return webview
  })
  const { reload } = attachWebviewStubs(guest, `orca-preview://01${'b'.repeat(30)}/docs/index.html`)
  act(() => {
    guest.dispatchEvent(new Event('did-stop-loading'))
  })

  act(() => {
    useAppStore.setState({
      runtimeStatusByEnvironmentId: new Map([['env-5', makeHostStatus('env-5', 'offline', 1)]])
    })
  })
  act(() => {
    useAppStore.setState({
      runtimeStatusByEnvironmentId: new Map([['env-5', makeHostStatus('env-5', 'live', 2)]])
    })
  })

  expect(api.mintGrant).toHaveBeenCalledTimes(1)
  expect(api.revokeGrant).not.toHaveBeenCalled()
  expect(reload).not.toHaveBeenCalled()
  expect(api.telemetryTrack).not.toHaveBeenCalled()
})

it('does not hang passive restore on an idle relayed WSL host and keeps wake false on recovery', async () => {
  const api = stubDocPreviewApi()
  const relayedWslEnvId = 'relayed-wsl:paired-1:wsl-1'
  useAppStore.setState({
    startupWorktreeRefreshCompleted: false,
    runtimeEnvironmentCatalogHydrated: false,
    worktreesByRepo: {
      repo: [
        makeWorktree({
          id: 'wt-wsl',
          repoId: 'repo',
          path: '/repo',
          hostId: `runtime:${relayedWslEnvId}`,
          runtimeOwnerEnvironmentId: relayedWslEnvId
        })
      ]
    },
    runtimeStatusByEnvironmentId: new Map()
  })

  const { container } = renderPreview({
    previewId: 'relayed-wsl-passive',
    worktreeId: 'wt-wsl',
    worktreeRoot: '/repo',
    runtimeEnvironmentId: relayedWslEnvId
  })

  const firstGuest = await waitFor(() => {
    const webview = container.querySelector('webview')
    if (!webview) {
      throw new Error('Passive relayed WSL preview should not hang on startup')
    }
    return webview
  })
  expect(api.mintGrant).toHaveBeenCalledTimes(1)
  expect(api.mintGrant.mock.calls[0]?.[0]?.wake).toBe(false)

  const firstGrantId = `01${'b'.repeat(30)}`
  attachWebviewStubs(firstGuest, `orca-preview://${firstGrantId}/docs/index.html`)
  act(() => {
    api.emitFailure({
      grantId: firstGrantId,
      relativePath: 'docs/index.html',
      reason: 'unreadable'
    })
    firstGuest.dispatchEvent(new Event('did-stop-loading'))
  })
  expect(screen.getByText('Preview unavailable')).toBeTruthy()

  // Host wakes elsewhere and regains contact: passive recovery still keeps wake false.
  act(() => {
    useAppStore.setState({
      startupWorktreeRefreshCompleted: true,
      runtimeEnvironmentCatalogHydrated: true,
      runtimeStatusByEnvironmentId: new Map([
        [relayedWslEnvId, makeHostStatus(relayedWslEnvId, 'live', 2)]
      ])
    })
  })

  await waitFor(() => {
    expect(api.mintGrant).toHaveBeenCalledTimes(2)
  })
  expect(api.mintGrant.mock.calls[1]?.[0]?.wake).toBe(false)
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

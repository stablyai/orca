import { afterEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const onDiscardCheck: { fn: (() => void) | null } = { fn: null }
  return {
    callRuntimeEnvironment: vi.fn(),
    canReleaseClean: { value: true },
    onDiscardCheck
  }
})

vi.mock('electron', () => ({
  session: { fromPartition: vi.fn() }
}))

vi.mock('../../runtime/environments/requests/runtime-environment-transport-routing', () => ({
  callRuntimeEnvironment: mocks.callRuntimeEnvironment
}))

vi.mock('../../runtime/environments/catalog/runtime-environment-registry-root', () => ({
  getRuntimeEnvironmentRegistryRoot: () => '/user-data'
}))

vi.mock('../guest-lifecycle/manager/registration/browser-guest-discard-protection', () => ({
  refreshBrowserGuestDiscardProtection: async () => {
    const allowed = mocks.canReleaseClean.value
    mocks.onDiscardCheck.fn?.()
    return allowed
  },
  readBrowserGuestDiscardProtection: () => ({
    protection: 'protected',
    reason: mocks.canReleaseClean.value ? 'url' : 'dirty'
  })
}))

import { setBrowserGuestSemanticVisibility } from '../guest-lifecycle/manager/registration/browser-guest-idle-protection'
import { mintDocPreviewGrant, revokeAllDocPreviewGrants } from './doc-preview-grant-registry'
import { handleDocPreviewRequest } from './doc-preview-protocol'
import { trackDocPreviewCommit, trackDocPreviewVisibility } from './doc-preview-retention'

function makeGuest(url: string) {
  const reload = vi.fn()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal WebContents double covering the methods checked by doc-preview retention.
  const guest = {
    isDestroyed: () => false,
    isLoading: () => false,
    isBeingCaptured: () => false,
    isDevToolsOpened: () => false,
    getURL: () => url,
    reload
  } as unknown as Electron.WebContents
  return { guest, reload }
}

function setupWorkspaceHost(stats: Map<string, { mtime: number; size: number }>) {
  const statWaiters = new Map<string, (() => void)[]>()
  mocks.callRuntimeEnvironment.mockImplementation(
    async (_root, _env, method: string, params: Record<string, unknown>) => {
      const relativePath = String(params.relativePath)
      if (method === 'files.readDocPreview') {
        return {
          ok: true,
          result: { content: 'body { color: red; }', isBinary: false }
        }
      }
      if (method === 'files.stat') {
        const entry = stats.get(relativePath)
        const result = entry
          ? { ok: true, result: { ...entry, isDirectory: false } }
          : { ok: false, error: { code: 'not_found', message: 'Not found' } }
        queueMicrotask(() => {
          const resolve = statWaiters.get(relativePath)?.shift()
          resolve?.()
        })
        return result
      }
      throw new Error(`Unexpected RPC method: ${method}`)
    }
  )
  return {
    nextStat: (relativePath: string) =>
      new Promise<void>((resolve) => {
        const list = statWaiters.get(relativePath) ?? []
        list.push(resolve)
        statWaiters.set(relativePath, list)
      }),
    nextDiscardCheck: () =>
      new Promise<void>((resolve) => {
        mocks.onDiscardCheck.fn = () => {
          mocks.onDiscardCheck.fn = null
          resolve()
        }
      })
  }
}

describe('doc-preview retention subresource invalidation', () => {
  afterEach(() => {
    revokeAllDocPreviewGrants()
    mocks.canReleaseClean.value = true
    mocks.onDiscardCheck.fn = null
    vi.clearAllMocks()
  })

  it('reloads a clean preview when a served stylesheet changes, but refreshes baseline on re-serve and respects dirty vetoes', async () => {
    const grant = mintDocPreviewGrant({
      owner: {
        kind: 'runtime',
        environmentId: 'env-local',
        worktreeSelector: 'id:wt-1',
        worktreeRoot: '/srv/repo'
      },
      requestBase: '/srv/repo',
      root: '/srv/repo/docs',
      entryRelativePath: 'docs/index.html',
      browserPageId: 'page-css'
    })
    const stats = new Map([
      ['docs/index.html', { mtime: 1000, size: 120 }],
      ['docs/styles.css', { mtime: 1000, size: 42 }],
      ['docs/data.json', { mtime: 1000, size: 20 }]
    ])
    const host = setupWorkspaceHost(stats)
    const pageUrl = `orca-preview://${grant.id}/docs/index.html`
    const { guest, reload } = makeGuest(pageUrl)

    try {
      const initialStats = Promise.all([
        host.nextStat('docs/index.html'),
        host.nextStat('docs/styles.css'),
        host.nextStat('docs/data.json')
      ])
      trackDocPreviewCommit(guest, pageUrl)
      expect(
        (await handleDocPreviewRequest(new Request(`orca-preview://${grant.id}/docs/styles.css`)))
          .status
      ).toBe(200)
      expect(
        (await handleDocPreviewRequest(new Request(`orca-preview://${grant.id}/docs/data.json`)))
          .status
      ).toBe(200)
      await initialStats

      // A self-refreshing page re-fetches data.json after an edit; its baseline updates so reveal does not reload.
      const refreshedData = host.nextStat('docs/data.json')
      stats.set('docs/data.json', { mtime: 1500, size: 30 })
      expect(
        (await handleDocPreviewRequest(new Request(`orca-preview://${grant.id}/docs/data.json`)))
          .status
      ).toBe(200)
      await refreshedData

      const unchangedReveal = Promise.all([
        host.nextStat('docs/index.html'),
        host.nextStat('docs/styles.css'),
        host.nextStat('docs/data.json')
      ])
      trackDocPreviewVisibility(guest, false)
      setBrowserGuestSemanticVisibility(guest, false)
      trackDocPreviewVisibility(guest, true)
      setBrowserGuestSemanticVisibility(guest, true)
      await unchangedReveal
      await Promise.resolve()
      expect(reload).not.toHaveBeenCalled()

      // Editing only the linked stylesheet while hidden reloads a clean retained preview.
      const reloaded = new Promise<void>((resolve) => {
        reload.mockImplementationOnce(() => resolve())
      })
      trackDocPreviewVisibility(guest, false)
      setBrowserGuestSemanticVisibility(guest, false)
      stats.set('docs/styles.css', { mtime: 2000, size: 55 })
      trackDocPreviewVisibility(guest, true)
      setBrowserGuestSemanticVisibility(guest, true)
      await reloaded
      expect(reload).toHaveBeenCalledTimes(1)

      // A dirty preview vetoes reload even when the linked stylesheet changed.
      mocks.canReleaseClean.value = false
      const discardChecked = host.nextDiscardCheck()
      trackDocPreviewVisibility(guest, false)
      setBrowserGuestSemanticVisibility(guest, false)
      stats.set('docs/styles.css', { mtime: 3000, size: 60 })
      trackDocPreviewVisibility(guest, true)
      setBrowserGuestSemanticVisibility(guest, true)
      await discardChecked
      await Promise.resolve()
      expect(reload).toHaveBeenCalledTimes(1)
    } finally {
      trackDocPreviewCommit(guest, null)
    }
  })
})

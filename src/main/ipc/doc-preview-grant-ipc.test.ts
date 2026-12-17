// A doc preview minted at launch restore, or mounted without a click, read with wake and so woke
// an idle relayed WSL host. The grant now carries whether a person opened it, and only its entry
// load wakes a relayed host, once; other hosts keep waking as before.
import { describe, expect, it, vi } from 'vitest'
import { DOC_PREVIEW_MINT_GRANT_CHANNEL } from '../../shared/document-preview/doc-preview-scheme'
import { toRelayedWslHostEnvironmentId } from '../../shared/remote-runtime/relay/relayed-wsl-host-id'
import type { DocPreviewGrantRequest } from './doc-preview-grant-ipc'
import type { IpcHandleListener } from './lazy-ipc-handle-group'

vi.mock('electron', () => ({ ipcMain: { handle: () => {}, on: () => {} } }))
vi.mock('../browser/guest-lifecycle/manager/browser-manager', () => ({
  browserManager: { getGuestWebContentsId: () => null }
}))
vi.mock('../browser/document-preview/doc-preview-protocol', () => ({
  installDocPreviewProtocolHandler: () => {}
}))
vi.mock('./browser/browser-renderer-trust', () => ({ isTrustedBrowserRenderer: () => true }))

const { registerDocPreviewGrantHandlers } = await import('./doc-preview-grant-ipc')
const { getDocPreviewGrant } =
  await import('../browser/document-preview/doc-preview-grant-registry')
const { takeDocPreviewReadIntent } =
  await import('../browser/document-preview/doc-preview-read-intent')

const handlers = new Map<string, IpcHandleListener>()
registerDocPreviewGrantHandlers({ handle: (channel, listener) => handlers.set(channel, listener) })

function mint(environmentId: string, wake?: boolean) {
  const request: DocPreviewGrantRequest = {
    owner: { kind: 'runtime', environmentId, worktreeSelector: 'id:wt', worktreeRoot: '/r' },
    requestBase: '/r',
    root: '/r/docs',
    entryRelativePath: 'docs/a.md',
    browserPageId: `page-${environmentId}-${wake}`,
    ...(wake === undefined ? {} : { wake })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only the sender, whose trust check is mocked here.
  const event = { sender: {} } as never
  const result = handlers.get(DOC_PREVIEW_MINT_GRANT_CHANNEL)?.(event, request)
  const grant =
    typeof result === 'object' && result !== null && 'grantId' in result
      ? getDocPreviewGrant(String(result.grantId))
      : null
  if (!grant) {
    throw new Error('grant was not minted')
  }
  return grant
}

const relayedId = toRelayedWslHostEnvironmentId({
  pairedEnvironmentId: 'windows',
  hostEnvironmentId: 'wsl:Ubuntu'
})

// Background, not untagged: an untagged read is passive only once the machine lists the host idle.
const passive = { background: true }

describe('doc preview grant wake', () => {
  it('wakes a relayed host only for the entry load of a grant a person opened, once', () => {
    const opened = mint(relayedId, true)
    // A subresource before the entry, then the entry: only the entry carries the open.
    expect(takeDocPreviewReadIntent(opened, 'docs/style.css')).toEqual(passive)
    expect(takeDocPreviewReadIntent(opened, 'docs/a.md')).toEqual({
      wake: true,
      wakeWslDistro: true
    })
    // A page's timer, auto-refresh or location.reload() re-reads the entry later: background.
    expect(takeDocPreviewReadIntent(opened, 'docs/a.md')).toEqual(passive)
    expect(takeDocPreviewReadIntent(mint(relayedId, false), 'docs/a.md')).toEqual(passive)
    expect(takeDocPreviewReadIntent(mint(relayedId), 'docs/a.md')).toEqual(passive)
  })

  it('only lets an explicit entry load wake the distro behind a Windows host', () => {
    const grant = mint('windows', true)
    expect(takeDocPreviewReadIntent(grant, 'docs/style.css')).toEqual({ wake: true })
    expect(takeDocPreviewReadIntent(grant, 'docs/a.md')).toEqual({
      wake: true,
      wakeWslDistro: true
    })
    expect(takeDocPreviewReadIntent(grant, 'docs/a.md')).toEqual({ wake: true })
  })

  it('keeps waking any other host, as before', () => {
    const grant = mint('server-1')
    expect(takeDocPreviewReadIntent(grant, 'docs/a.md')).toEqual({ wake: true })
    expect(takeDocPreviewReadIntent(grant, 'docs/a.md')).toEqual({ wake: true })
  })
})

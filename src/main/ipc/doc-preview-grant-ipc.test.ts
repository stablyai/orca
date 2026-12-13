// A doc preview minted at launch restore, or mounted without a click, read with wake and so woke
// an idle relayed WSL host. The grant now carries whether a person opened it, and its reads wake
// a relayed host only then; other hosts keep waking as before.
import { describe, expect, it, vi } from 'vitest'
import { DOC_PREVIEW_MINT_GRANT_CHANNEL } from '../../shared/document-preview/doc-preview-scheme'
import { toRelayedWslHostEnvironmentId } from '../../shared/remote-runtime/relay/relayed-wsl-host-id'
import type { DocPreviewGrantRequest } from './doc-preview-grant-ipc'
import type { IpcHandleListener } from './lazy-ipc-handle-group'

vi.mock('electron', () => ({ ipcMain: { handle: () => {}, on: () => {} } }))
vi.mock('../browser/guest-lifecycle/manager/browser-manager', () => ({
  browserManager: { getGuestWebContentsId: () => null }
}))
vi.mock('./browser/browser-renderer-trust', () => ({ isTrustedBrowserRenderer: () => true }))

const { registerDocPreviewGrantHandlers } = await import('./doc-preview-grant-ipc')
const { getDocPreviewGrant } =
  await import('../browser/document-preview/doc-preview-grant-registry')
const { docPreviewReadIntent } = await import('../browser/document-preview/doc-preview-read-intent')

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

describe('doc preview grant wake', () => {
  it('lets a relayed host’s reads wake only for a grant a person opened', () => {
    expect(docPreviewReadIntent(mint(relayedId, true))).toEqual({ wake: true })
    expect(docPreviewReadIntent(mint(relayedId, false))).toEqual({ background: true })
    expect(docPreviewReadIntent(mint(relayedId))).toEqual({ background: true })
  })

  it('keeps waking any other host, as before', () => {
    expect(docPreviewReadIntent(mint('server-1'))).toEqual({ wake: true })
  })
})

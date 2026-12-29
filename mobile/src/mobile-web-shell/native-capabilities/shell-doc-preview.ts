import { Buffer } from 'buffer'
import { randomUUID } from 'expo-crypto'
import type { OrcaMobileWebShellViewHandle } from '../../../modules/orca-mobile-web-shell/src/index'
import {
  supportsNativeDocPreview,
  type MobileDocPreviewEvent,
  type MobileDocPreviewResponse,
  type MobileDocPreviewRequest
} from '../../../modules/orca-mobile-web-shell/src/doc-preview'
import {
  BRIDGE_DOC_PREVIEW_VERB,
  docPreviewParamsSchema
} from '../bridge/native-capabilities/bridge-doc-preview-verb'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { scopeRpcClientToExecutionHost } from '../../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { docPreviewSha256Hex } from './doc-preview-digest'
import { createMobileDocPreviewGrants, encodeMobileDocPreviewEntry } from './doc-preview-grants'
import { readMobileDocPreviewResource, resolveDocPreviewRange } from './doc-preview-resource-read'

export const nativeDocPreviewSupported = supportsNativeDocPreview()

export function availableNativeGrants(grants: readonly string[]): readonly string[] {
  return nativeDocPreviewSupported
    ? grants
    : grants.filter((grant) => grant !== BRIDGE_DOC_PREVIEW_VERB)
}

type DocPreviewEntrySnapshot = {
  grantId: string
  path: string
  response: MobileDocPreviewResponse
}

function serveEntrySnapshot(
  entry: DocPreviewEntrySnapshot | null,
  request: MobileDocPreviewRequest
): MobileDocPreviewResponse | null {
  if (
    entry?.grantId !== request.grantId ||
    entry.path !== request.relativePath ||
    entry.response.status !== 200
  ) {
    return null
  }
  const bytes = Buffer.from(entry.response.contentBase64, 'base64')
  if (bytes.length !== entry.response.byteCount) {
    return null
  }
  if (!request.range) {
    return request.method === 'HEAD'
      ? {
          status: 200,
          contentType: entry.response.contentType,
          byteCount: bytes.length,
          contentBase64: ''
        }
      : entry.response
  }
  const range = resolveDocPreviewRange(request.range, bytes.length)
  if (!range) {
    return {
      status: 416,
      contentType: entry.response.contentType,
      byteCount: 0,
      contentBase64: '',
      contentRange: `bytes */${bytes.length}`
    }
  }
  return {
    status: 206,
    contentType: entry.response.contentType,
    byteCount: range.end - range.start + 1,
    contentBase64:
      request.method === 'HEAD'
        ? ''
        : bytes.subarray(range.start, range.end + 1).toString('base64'),
    contentRange: `bytes ${range.start}-${range.end}/${bytes.length}`
  }
}

export function createShellDocPreview(
  view: Pick<OrcaMobileWebShellViewHandle, 'openDocPreview' | 'closeDocPreview' | 'replyDocPreview'>
) {
  const grants = createMobileDocPreviewGrants()
  const pending = new Map<string, AbortController>()
  let disposed = false
  let active: {
    grantId: string
    client: RpcClient
    generation?: number
    path?: ReturnType<NonNullable<RpcClient['getActivePath']>>
    connectedAt: number | null
    unsubscribe: (() => void)[]
    entryPath?: string
  } | null = null
  let entry: DocPreviewEntrySnapshot | null = null

  const close = async (grantId: string) => {
    if (active?.grantId === grantId) {
      const { unsubscribe } = active
      active = null
      entry = null
      for (const stop of unsubscribe) {
        stop()
      }
      for (const controller of pending.values()) {
        controller.abort()
      }
      pending.clear()
    }
    grants.close(grantId)
    await view.closeDocPreview(grantId).catch(() => {})
  }
  const revoke = () => {
    if (active) {
      void close(active.grantId)
    }
  }
  const isCurrentGrant = (grantId: string, client: RpcClient | null) => {
    if (active?.grantId !== grantId) {
      return false
    }
    if (
      active.client !== client ||
      client.getState() !== 'connected' ||
      active.generation !== client.getGeneration?.() ||
      active.path !== client.getActivePath?.() ||
      active.connectedAt !== client.getLastConnectedAt()
    ) {
      revoke()
      return false
    }
    return true
  }
  const read = (request: MobileDocPreviewRequest, client: RpcClient, signal?: AbortSignal) =>
    grants
      .read(
        request,
        (source, implicitRoot, readSignal) =>
          readMobileDocPreviewResource(
            source.executionHost
              ? scopeRpcClientToExecutionHost(client, source.executionHost)
              : client,
            {
              worktree: `id:${source.worktreeId}`,
              relativePath: request.relativePath,
              entryRelativePath: source.entryRelativePath,
              implicitRootRelativePath: implicitRoot,
              authorizedRootRelativePaths: source.allowWorkspaceResources ? [''] : []
            },
            request,
            readSignal
          ),
        signal
      )
      .catch(() => null)

  return {
    revoke,
    dispose() {
      disposed = true
      revoke()
    },
    async serve(params: unknown, client: RpcClient | null) {
      const request = docPreviewParamsSchema.parse(params)
      if (request.action === 'close') {
        await close(request.grantId)
        return { preview: null }
      }
      if (disposed || client?.getState() !== 'connected') {
        return { preview: null }
      }
      const path = request.entryRelativePath
      const encodedEntry = encodeMobileDocPreviewEntry(path)
      if (encodedEntry === null) {
        return { preview: null }
      }
      // WebView requests do not always identify their source frame. Keep one live grant per view.
      revoke()
      const grantId = randomUUID().replaceAll('-', '')
      if (!grants.open(grantId, request)) {
        return { preview: null }
      }
      const unsubscribe: (() => void)[] = []
      active = {
        grantId,
        client,
        generation: client.getGeneration?.(),
        path: client.getActivePath?.(),
        connectedAt: client.getLastConnectedAt(),
        unsubscribe,
        entryPath: path
      }
      // migrateTo publishes state even when the connection stays connected.
      const checkConnection = () => isCurrentGrant(grantId, client)
      unsubscribe.push(client.onStateChange(checkConnection))
      const stopPath = client.onConnectionPathChange?.(checkConnection)
      if (stopPath) {
        unsubscribe.push(stopPath)
      }
      try {
        const response = await read(
          { requestId: grantId, grantId, relativePath: path, method: 'GET' },
          client
        )
        if (response?.status === 200 && isCurrentGrant(grantId, client)) {
          const approvedDigest = request.approvedEntrySha256
          const entryDigest = docPreviewSha256Hex(Buffer.from(response.contentBase64, 'base64'))
          if (
            (request.allowWorkspaceResources && approvedDigest === undefined) ||
            (approvedDigest !== undefined && approvedDigest !== entryDigest)
          ) {
            await close(grantId)
            return { preview: null }
          }
          entry = { grantId, path, response }
          const url = await view.openDocPreview(grantId, encodedEntry)
          if (url && isCurrentGrant(grantId, client)) {
            return { preview: { grantId, url } }
          }
        }
      } catch {}
      await close(grantId)
      return { preview: null }
    },
    async read(request: MobileDocPreviewEvent, client: RpcClient | null) {
      if ('cancelled' in request) {
        pending.get(request.requestId)?.abort()
        return
      }
      if (!isCurrentGrant(request.grantId, client) || !client) {
        return
      }
      const controller = new AbortController()
      pending.set(request.requestId, controller)
      try {
        const response: MobileDocPreviewResponse | null =
          request.relativePath === active?.entryPath
            ? serveEntrySnapshot(entry, request)
            : await read(request, client, controller.signal)
        if (!controller.signal.aborted && isCurrentGrant(request.grantId, client)) {
          await view.replyDocPreview(
            request.requestId,
            response?.status ?? 404,
            response?.contentType ?? 'text/plain; charset=utf-8',
            response?.byteCount ?? 0,
            response?.contentRange ?? null,
            response?.contentBase64 ?? ''
          )
        }
      } catch {
        // The view may have unmounted before the reply crossed the native boundary.
      } finally {
        pending.delete(request.requestId)
      }
    }
  }
}

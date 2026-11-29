import { randomUUID } from 'expo-crypto'
import type { NativeSyntheticEvent } from 'react-native'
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
import { createMobileDocPreviewGrants } from './doc-preview-grants'
import { readMobileDocPreviewResource } from './doc-preview-resource-read'

export const nativeDocPreviewSupported = supportsNativeDocPreview()

export function availableNativeGrants(grants: readonly string[]): readonly string[] {
  return nativeDocPreviewSupported
    ? grants
    : grants.filter((grant) => grant !== BRIDGE_DOC_PREVIEW_VERB)
}

export function createShellDocPreview(view: OrcaMobileWebShellViewHandle) {
  const grants = createMobileDocPreviewGrants()
  const pending = new Map<string, AbortController>()
  let disposed = false
  let active: { grantId: string; client: RpcClient; generation: number | undefined } | null = null
  let entry: { grantId: string; path: string; response: MobileDocPreviewResponse } | null = null

  const close = async (grantId: string) => {
    if (active?.grantId === grantId) {
      active = null
      entry = null
    }
    grants.close(grantId)
    await view.closeDocPreview(grantId).catch(() => {})
  }
  const revoke = () => {
    if (active) {
      void close(active.grantId)
    }
    for (const controller of pending.values()) {
      controller.abort()
    }
    pending.clear()
  }
  const isCurrentClient = (client: RpcClient | null) =>
    active?.client === client && active.generation === client?.getGeneration?.()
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
      if (disposed || !client) {
        return { preview: null }
      }
      // WebView requests do not always identify their source frame. Keep one live grant per view.
      revoke()
      const grantId = randomUUID().replaceAll('-', '')
      if (!grants.open(grantId, request)) {
        return { preview: null }
      }
      active = { grantId, client, generation: client.getGeneration?.() }
      const path = request.entryRelativePath
      try {
        const response = await read(
          { requestId: grantId, grantId, relativePath: path, method: 'GET' },
          client
        )
        if (response?.status === 200 && grants.has(grantId) && isCurrentClient(client)) {
          entry = { grantId, path, response }
          const url = await view.openDocPreview(
            grantId,
            path.split('/').map(encodeURIComponent).join('/')
          )
          if (url && grants.has(grantId) && isCurrentClient(client)) {
            return { preview: { grantId, url } }
          }
        }
      } catch {}
      await close(grantId)
      return { preview: null }
    },
    async read(event: NativeSyntheticEvent<MobileDocPreviewEvent>, client: RpcClient | null) {
      const request = event.nativeEvent
      if ('cancelled' in request) {
        pending.get(request.requestId)?.abort()
        return
      }
      if (disposed) {
        return
      }
      if (active?.grantId === request.grantId && !isCurrentClient(client)) {
        revoke()
        return
      }
      const controller = new AbortController()
      pending.set(request.requestId, controller)
      try {
        let response: MobileDocPreviewResponse | null
        if (
          entry?.grantId === request.grantId &&
          entry.path === request.relativePath &&
          request.method === 'GET' &&
          request.range === undefined
        ) {
          response = entry.response
          entry = null
        } else {
          response = client ? await read(request, client, controller.signal) : null
        }
        if (!controller.signal.aborted) {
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

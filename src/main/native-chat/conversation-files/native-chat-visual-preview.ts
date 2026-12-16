import { nativeChatVisualIsolatedCsp } from '../../../shared/native-chat/visuals/native-chat-visual-csp'
import { NATIVE_CHAT_VISUAL_MAX_BYTES } from '../../../shared/native-chat/visuals/native-chat-visual-directive'
import {
  visualImageLabels,
  composeNativeChatVisualPage,
  readNativeChatVisualImages
} from '../../../shared/native-chat/visuals/native-chat-visual-image-loading'
import type { AgentSessionReadVisualImageResult } from '../../../shared/rpc-contract/structured-agent-session/agent-session-visual-params'
import {
  getDocPreviewGrant,
  type DocPreviewGrant
} from '../../browser/document-preview/doc-preview-grant-registry'
import { takeDocPreviewReadIntent } from '../../browser/document-preview/doc-preview-read-intent'
import { translateMain } from '../../i18n/main-i18n'
import { getRuntimeEnvironmentRegistryRoot } from '../../ipc/runtime-environments/catalog/runtime-environment-registry-root'
import { callRuntimeEnvironment } from '../../ipc/runtime-environments/requests/runtime-environment-transport-routing'
import { isNativeChatVisualPreview } from './native-chat-visual-guest-location'

export async function nativeChatVisualPreviewResponse(
  grant: DocPreviewGrant,
  bytes: Buffer,
  signal: AbortSignal,
  headers: Record<string, string>
): Promise<Response | null> {
  if (
    bytes.length > NATIVE_CHAT_VISUAL_MAX_BYTES ||
    !isNativeChatVisualPreview(grant, grant.entryRelativePath)
  ) {
    return null
  }
  let html: string
  try {
    html = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return null
  }
  const wanted = (): boolean => !signal.aborted && getDocPreviewGrant(grant.id) === grant
  const { environmentId, worktreeSelector } = grant.owner
  const images = await readNativeChatVisualImages({
    html,
    wanted,
    previous: () => undefined,
    call: async (params) => {
      if (!wanted()) {
        return 'unreachable'
      }
      try {
        const response = await callRuntimeEnvironment(
          getRuntimeEnvironmentRegistryRoot(),
          environmentId,
          'agentSession.readVisualImage',
          { ...params, scratchFolder: worktreeSelector, sharedCopy: true },
          15_000,
          undefined,
          undefined,
          { ...takeDocPreviewReadIntent(grant, params.src), signal }
        )
        if (!response.ok) {
          return response.error.code === 'method_not_found' ? 'unsupported' : 'unreachable'
        }
        return response.result as AgentSessionReadVisualImageResult
      } catch {
        return 'unreachable'
      }
    }
  })
  if (images === 'abandoned' || !wanted()) {
    return new Response(null, { status: 404 })
  }
  if (images.reads.size === 0) {
    return null
  }
  const body = composeNativeChatVisualPage(html, images, visualImageLabels(translateMain))
  return new Response(body, {
    headers: {
      ...headers,
      'Content-Security-Policy': nativeChatVisualIsolatedCsp(),
      'Content-Length': String(Buffer.byteLength(body))
    }
  })
}

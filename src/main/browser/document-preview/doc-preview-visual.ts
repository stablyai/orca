import { desktopServerCalls } from '../../runtime/environments/requests/desktop-server-calls'
import { NATIVE_CHAT_VISUAL_MAX_BYTES } from '#shared/native-chat/visuals/native-chat-visual-directive'
import {
  isNativeChatVisualImagePage,
  visualImageLabels,
  composeNativeChatVisualPage,
  readNativeChatVisualImages
} from '#shared/native-chat/visuals/native-chat-visual-image-loading'
import { getDocPreviewGrant, type DocPreviewGrant } from './doc-preview-grant-registry'
import { takeDocPreviewReadIntent } from './doc-preview-read-intent'
import { translateMain } from '../../i18n/main-i18n'
import { getRuntimeEnvironmentRegistryRoot } from '../../runtime/environments/catalog/runtime-environment-registry-root'
import { callRuntimeEnvironment } from '../../runtime/environments/requests/runtime-environment-transport-routing'
import { isNativeChatVisualPreview } from './native-chat-visual-guest-location'
import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'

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
        const response = await (desktopServerCalls?.call ?? callRuntimeEnvironment)(
          getRuntimeEnvironmentRegistryRoot(),
          environmentId,
          'agentSession.readVisualImage',
          { ...params, scratchFolder: worktreeSelector, sharedCopy: true },
          15_000,
          undefined,
          undefined,
          { ...takeDocPreviewReadIntent(grant, params.src, signal), signal }
        )
        if (!response.ok) {
          if (params.literalAmpersands && response.error.code === 'invalid_argument') {
            return { ok: false, error: response.error.code }
          }
          return isMethodMissing(response.error, HOSTS_BEFORE.v1_4_292)
            ? 'unsupported'
            : 'unreachable'
        }
        const result = response.result
        if (isNativeChatVisualImagePage(result)) {
          return result
        }
        // This preview has no cached revision, so only a page or a refusal is valid.
        const error =
          result &&
          typeof result === 'object' &&
          'ok' in result &&
          result.ok === false &&
          'error' in result &&
          typeof result.error === 'string'
            ? result.error
            : 'unavailable'
        return { ok: false, error }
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
      'Content-Length': String(Buffer.byteLength(body))
    }
  })
}

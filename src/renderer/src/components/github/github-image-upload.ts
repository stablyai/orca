import type { RpcSendParams } from '#shared/rpc-contract/rpc-send-params'
import type {
  ParamsThen,
  TypedReplyMethod,
  UntypedReplyMethod
} from '#shared/rpc-contract/rpc-typed-call'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { RpcMethodName } from '../../../../shared/rpc-contract/rpc-params-catalog.generated'
import type { GitHubAttachmentTarget } from '../../../../shared/rpc-contract/github/github-attachment-params'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  assertGitHubImage,
  GITHUB_IMAGE_ATTACHMENT_CAPABILITY
} from '../../../../shared/github/attachments/image-attachment'
import { CLIPBOARD_IMAGE_UPLOAD_CHUNK_BASE64_CHARS } from '../../../../shared/rpc-contract/clipboard/clipboard-params'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { getRuntimeEnvironmentRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { readStoredWebRuntimeEnvironment } from '@/web/pairing/web-runtime-environment'
import { callAbortableGitHubImageUpload } from './github-image-upload-local-call'
import { blobToBase64 } from '@/lib/clipboard/images/image-blob-png'
import { translate } from '@/i18n/i18n'

type UploadCall = {
  <Method extends TypedReplyMethod>(
    method: Method,
    ...rest: ParamsThen<RpcSendParams<Method>, [signal?: AbortSignal]>
  ): Promise<RpcResultByMethod[Method]>
  <T, Method extends RpcMethodName = RpcMethodName>(
    method: UntypedReplyMethod<Method, RpcMethodName>,
    params?: unknown,
    signal?: AbortSignal
  ): Promise<NoInfer<T>>
}

export type GitHubImageUploadAddress = {
  runtime: RuntimeClientTarget
  target: GitHubAttachmentTarget
}

export function captureGitHubImageUpload(
  address: GitHubImageUploadAddress
): (file: File, signal?: AbortSignal) => Promise<string> {
  const target = structuredClone(address.target)
  const webEnvironment =
    isWebClientLocation() && address.runtime.kind === 'local'
      ? readStoredWebRuntimeEnvironment()
      : null
  if (isWebClientLocation() && address.runtime.kind === 'local' && !webEnvironment) {
    throw new Error(
      translate('web.runtime.pairServerFirst', 'Pair this web client with an Orca server first.')
    )
  }
  const runtime = webEnvironment
    ? { kind: 'environment' as const, environmentId: webEnvironment.id }
    : { ...address.runtime }
  const options = {
    expectedEnvironmentPairingRevision:
      runtime.kind === 'environment'
        ? getRuntimeEnvironmentRevision(runtime.environmentId)
        : undefined
  }
  const call: UploadCall = <T>(method: RpcMethodName, params?: unknown, signal?: AbortSignal) =>
    runtime.kind === 'local' && signal
      ? callAbortableGitHubImageUpload<T>(method, params, signal)
      : callRuntimeRpc<T>(runtime, method, params, { ...options, timeoutMs: 120_000, signal })
  let supported: Promise<void> | undefined
  return async (file, signal) => {
    signal?.throwIfAborted()
    assertGitHubImage(file.type, file.size)
    if (!supported) {
      const probe = call('status.get', undefined, signal)
        // Retry only a failed check; a host without the capability refuses the whole batch.
        .catch((error) => {
          if (supported === probe) {
            supported = undefined
          }
          throw error
        })
        .then((status) => {
          if (!status.capabilities?.includes(GITHUB_IMAGE_ATTACHMENT_CAPABILITY)) {
            throw new Error(
              'This Orca server cannot upload images yet. Update it, or use an image URL.'
            )
          }
        })
      supported = probe
    }
    await supported
    const contentBase64 = await blobToBase64(file, signal)
    signal?.throwIfAborted()
    // Keep the allocation response so retirement can release even a late staging ID.
    const { uploadId } = await call('clipboard.startImageUpload', {
      expectedBase64Length: contentBase64.length,
      fileName: file.name
    })
    try {
      signal?.throwIfAborted()
      for (
        let offset = 0;
        offset < contentBase64.length;
        offset += CLIPBOARD_IMAGE_UPLOAD_CHUNK_BASE64_CHARS
      ) {
        await call(
          'clipboard.appendImageUploadChunk',
          {
            uploadId,
            offset,
            contentBase64: contentBase64.slice(
              offset,
              offset + CLIPBOARD_IMAGE_UPLOAD_CHUNK_BASE64_CHARS
            )
          },
          signal
        )
      }
      const result = await call<{ url: string }>(
        'github.uploadAttachment',
        {
          uploadId,
          target,
          fileName: file.name || 'image.png',
          contentType: file.type
        },
        signal
      )
      return result.url
    } catch (error) {
      await call('clipboard.abortImageUpload', { uploadId }).catch(() => {})
      throw error
    }
  }
}

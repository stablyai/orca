import { toast } from 'sonner'
import type { ArtifactPublishResult, ArtifactWriteRequest } from '#shared/artifacts/artifacts'
import {
  ARTIFACT_MAX_CONTENT_BYTES,
  ARTIFACT_MAX_REQUEST_BYTES,
  ARTIFACT_RATE_LIMITED_CODE,
  artifactContentByteLength,
  artifactWriteRequestByteLength
} from '#shared/artifacts/artifacts'
import { translate } from '@/i18n/i18n'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { useAppStore } from '@/store'

const LOCAL_RUNTIME = { kind: 'local' } as const

type ArtifactPublishPreparationErrorCode =
  | 'empty'
  | 'too-large'
  | 'unreadable'
  | 'visual-unreadable'
  | 'unsupported'
  | 'binary'

export class ArtifactPublishPreparationError extends Error {
  constructor(
    readonly code: ArtifactPublishPreparationErrorCode,
    options?: ErrorOptions
  ) {
    super(code, options)
    this.name = 'ArtifactPublishPreparationError'
  }
}

const POSIX_ERRNO_RE =
  /\b(ENOENT|EACCES|EPERM|EISDIR|ENOTDIR|ELOOP|ENAMETOOLONG|EIO|EBUSY|ETIMEDOUT|ECONNREFUSED|ECONNRESET|EHOSTUNREACH)\b/

function describeErrorCause(cause: unknown): { name?: string; code?: string } | undefined {
  if (cause === undefined) {
    return undefined
  }
  if (cause instanceof Error) {
    const explicitCode =
      'code' in cause && typeof cause.code === 'string' && cause.code ? cause.code : undefined
    const code = explicitCode ?? cause.message.match(POSIX_ERRNO_RE)?.[1]
    return { name: cause.name, ...(code ? { code } : {}) }
  }
  return { name: typeof cause }
}

function validateArtifactPublishRequest(request: ArtifactWriteRequest): ArtifactWriteRequest {
  if (!request.content) {
    throw new ArtifactPublishPreparationError('empty')
  }
  if (
    artifactContentByteLength(request.content) > ARTIFACT_MAX_CONTENT_BYTES ||
    artifactWriteRequestByteLength(request) > ARTIFACT_MAX_REQUEST_BYTES
  ) {
    throw new ArtifactPublishPreparationError('too-large')
  }
  return request
}

/** A request the sharer should hear about first: `notice` says what the shared copy leaves out. */
export type PreparedArtifactRequest = { request: ArtifactWriteRequest; notice: string }

export type ArtifactRequestSource = () => Promise<ArtifactWriteRequest | PreparedArtifactRequest>

/** With `hold`, a request that carries a notice goes to it instead of publishing, for the sharer to confirm. */
export async function publishArtifactFromSurface(
  createRequest: ArtifactRequestSource,
  hold?: (prepared: PreparedArtifactRequest) => void
): Promise<ArtifactPublishResult | null> {
  try {
    // Why first and once: the click captures what is shared; a sign-in or retry must not re-read it.
    const created = await createRequest()
    const request = validateArtifactPublishRequest('notice' in created ? created.request : created)
    if ('notice' in created && hold) {
      hold({ request, notice: created.notice })
      return null
    }
    if (!(await ensureArtifactAccountConnected())) {
      return null
    }
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const result = await callRuntimeRpc(LOCAL_RUNTIME, 'artifacts.publish', request)
      if (result.status === 'ok') {
        showArtifactPublishedToast(result.value)
        return result.value
      }
      if (result.status === 'unconfigured') {
        toast.error(
          translate(
            'auto.components.artifacts.artifact-publish-flow.9a078a0c65',
            'Artifact sharing is unavailable'
          ),
          { description: result.message }
        )
        return null
      }
      if (attempt === 0 && (await reconnectArtifactAccount())) {
        continue
      }
      toast.error(
        translate(
          'auto.components.artifacts.artifact-publish-flow.bba20daa6d',
          'Sign in to Orca and try again.'
        )
      )
      return null
    }
  } catch (error) {
    if (error instanceof ArtifactPublishPreparationError) {
      const cause = describeErrorCause(error.cause)
      console.error('Failed to publish artifact:', {
        code: error.code,
        ...(cause ? { cause } : {})
      })
    } else {
      console.error('Failed to publish artifact:', error)
    }
    toast.error(
      translate(
        'auto.components.artifacts.artifact-publish-flow.54b1805328',
        'Could not share artifact'
      ),
      error instanceof ArtifactPublishPreparationError
        ? { description: artifactPreparationErrorDescription(error.code) }
        : // The desktop already wrote the limit and its reset time into the message.
          error instanceof RuntimeRpcCallError && error.code === ARTIFACT_RATE_LIMITED_CODE
          ? { description: error.message }
          : undefined
    )
  }
  return null
}

/** Deletes the source's public link; false when that failed, which the surface says beside the link. */
export async function unpublishArtifactFromSurface(sourceKey: string): Promise<boolean> {
  try {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const result = await callRuntimeRpc(LOCAL_RUNTIME, 'artifacts.unshare', { sourceKey })
      if (result.status === 'ok') {
        return true
      }
      if (result.status === 'unconfigured' || attempt > 0 || !(await reconnectArtifactAccount())) {
        console.error('Failed to stop sharing artifact:', result.status)
        return false
      }
    }
  } catch (error) {
    console.error('Failed to stop sharing artifact:', error)
  }
  return false
}

async function ensureArtifactAccountConnected(): Promise<boolean> {
  const state = useAppStore.getState()
  if (state.orcaProfileAuthStatus?.state === 'connected') {
    return true
  }
  return (await state.connectCurrentOrcaProfile())?.status === 'connected'
}

async function reconnectArtifactAccount(): Promise<boolean> {
  return (await useAppStore.getState().connectCurrentOrcaProfile())?.status === 'connected'
}

function showArtifactPublishedToast(result: ArtifactPublishResult): void {
  toast.success(
    result.change === 'created'
      ? translate('auto.components.artifacts.artifact-publish-flow.430019efd0', 'Artifact shared')
      : translate('auto.components.artifacts.artifact-publish-flow.2fc727c831', 'Artifact updated')
  )
}

function artifactPreparationErrorDescription(code: ArtifactPublishPreparationErrorCode): string {
  switch (code) {
    case 'empty':
      return translate(
        'auto.components.artifacts.artifact-publish-flow.fbb5018602',
        'This file is empty.'
      )
    case 'too-large':
      return translate(
        'auto.components.artifacts.artifact-publish-flow.6112db5a1c',
        'This artifact is too large to share.'
      )
    case 'unreadable':
      return translate(
        'auto.components.artifacts.artifact-publish-flow.e2ed5acd8c',
        "Orca couldn't read this file. Check that it still exists and you can open it, then try again."
      )
    case 'visual-unreadable':
      return translate(
        'auto.components.artifacts.artifact-publish-flow.visualUnreadable',
        "Couldn't read this visual to share it."
      )
    case 'unsupported':
      return translate(
        'auto.components.artifacts.artifact-publish-flow.6d475e9b25',
        'Only local HTML and Markdown files can be shared as artifacts.'
      )
    case 'binary':
      return translate(
        'auto.components.artifacts.artifact-publish-flow.29a406be09',
        'Artifacts must contain text.'
      )
  }
}

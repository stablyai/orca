import { toast } from 'sonner'
import type {
  ArtifactCloudOperation,
  ArtifactPublishResult,
  ArtifactWriteRequest
} from '../../../../shared/artifacts/artifacts'
import {
  ARTIFACT_RATE_LIMITED_CODE,
  ARTIFACT_RECOVERY_REQUIRED_CODE,
  artifactWriteFits
} from '../../../../shared/artifacts/artifacts'
import { translate } from '@/i18n/i18n'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { useAppStore } from '@/store'

const LOCAL_RUNTIME = { kind: 'local' } as const

export type ArtifactPublishPreparationErrorCode =
  | 'empty'
  | 'too-large'
  | 'unreadable'
  | 'visual-unreadable'
  | 'unsupported'
  | 'binary'

export class ArtifactPublishPreparationError extends Error {
  constructor(readonly code: ArtifactPublishPreparationErrorCode) {
    super(code)
  }
}

export function validateArtifactPublishRequest(
  request: ArtifactWriteRequest
): ArtifactWriteRequest {
  if (!request.content) {
    throw new ArtifactPublishPreparationError('empty')
  }
  if (!artifactWriteFits(request)) {
    throw new ArtifactPublishPreparationError('too-large')
  }
  return request
}

/** A request the sharer should hear about first: `notice` says what the shared copy leaves out. */
export type PreparedArtifactRequest = {
  request: ArtifactWriteRequest
  notice: string
  recoveryConfirmation?: string
  assetReview?: {
    originalOnly?: boolean
    applyBase?: (base: string) => Promise<ArtifactWriteRequest | PreparedArtifactRequest>
  }
}

export type ArtifactRequestSource = () => Promise<ArtifactWriteRequest | PreparedArtifactRequest>

/** With `hold`, a request that carries a notice goes to it instead of publishing, for the sharer to confirm. */
export async function publishArtifactFromSurface(
  createRequest: ArtifactRequestSource,
  hold?: (prepared: PreparedArtifactRequest) => void,
  recovery?: { slug: string; onStale: () => void }
): Promise<ArtifactPublishResult | null> {
  let request: ArtifactWriteRequest | undefined
  try {
    // Why first and once: the click captures what is shared; a sign-in or retry must not re-read it.
    const created = await createRequest()
    const revision = 'notice' in created ? created.request : created
    request = validateArtifactPublishRequest(
      recovery ? { ...revision, recoveredSlug: recovery.slug } : revision
    )
    if ('notice' in created && created.assetReview && !hold) {
      return null
    }
    if ('notice' in created && hold) {
      hold({ ...created, request })
      return null
    }
    if (!(await ensureArtifactAccountConnected())) {
      return null
    }
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const result = await callRuntimeRpc<ArtifactCloudOperation<ArtifactPublishResult>>(
        LOCAL_RUNTIME,
        'artifacts.publish',
        request
      )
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
    if (
      request &&
      hold &&
      error instanceof RuntimeRpcCallError &&
      error.code === ARTIFACT_RECOVERY_REQUIRED_CODE
    ) {
      const confirmation = error.response.error.data
      if (typeof confirmation === 'string' && /^[a-f0-9]{64}$/.test(confirmation)) {
        hold({
          request,
          recoveryConfirmation: confirmation,
          notice: translate(
            'auto.components.artifacts.ArtifactPublishButton.pendingWarning',
            'Recovering the link resends the saved version and may make it public. Share again to update it. Discarding recovery shares the new version and leaves any earlier link active. You can revoke links in Artifacts.'
          )
        })
        return null
      }
      recovery?.onStale()
      toast.error(
        translate(
          'auto.components.artifacts.ArtifactPublishButton.staleConfirmation',
          'The pending share changed. Check the current link and try again.'
        )
      )
      return null
    }
    console.error('Failed to publish artifact:', error)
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
        "Orca couldn't read this file. Open it from a workspace and try again."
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

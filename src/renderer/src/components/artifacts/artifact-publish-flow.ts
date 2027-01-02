import { toast } from 'sonner'
import type {
  ArtifactCloudOperation,
  ArtifactPublishResult,
  ArtifactWriteRequest
} from '#shared/artifacts/artifacts'
import {
  ARTIFACT_MAX_CONTENT_BYTES,
  ARTIFACT_MAX_REQUEST_BYTES,
  ARTIFACT_RATE_LIMITED_CODE,
  ARTIFACT_PUBLICATION_CONFLICT_CODE,
  artifactContentByteLength,
  artifactWriteRequestByteLength
} from '#shared/artifacts/artifacts'
import {
  isOrcaCloudTeamFeatureBlocked,
  ORCA_CLOUD_TEAM_POLICY_FLAGS
} from '#shared/orca-profiles/orca-cloud-team-policy'
import { translate } from '@/i18n/i18n'
import { beginAsyncClipboardCopy } from '@/lib/clipboard/copy-clipboard-text'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { useAppStore } from '@/store'
import { copyArtifactLink } from './artifact-link-actions'

const LOCAL_RUNTIME = { kind: 'local' } as const

let sharingHolders = 0
let sharingTurnedOnForShare = false
let pendingSharingRollback: Promise<void> | null = null
/** Shared, so reopening the popover joins the sign-in already waiting in the browser. */
let pendingSignIn: Promise<boolean> | null = null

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

export type PublishedArtifact = {
  shareUrl: string
  change: ArtifactPublishResult['change']
  copied: boolean
}

/** Signs in, turns sharing on, uploads and copies the link, as far as each is still needed. */
export async function publishArtifactFromSurface(
  createRequest: ArtifactRequestSource,
  {
    hold,
    turnOnSharing,
    isAbandoned,
    onUploadingChange
  }: {
    /** Takes a request that carries a notice instead of publishing it, for the sharer to confirm. */
    hold?: (prepared: PreparedArtifactRequest) => void
    turnOnSharing: boolean
    /** Asked before each public step: a share dismissed during sign-in must not go out later. */
    isAbandoned: () => boolean
    onUploadingChange: (uploading: boolean) => void
  }
): Promise<PublishedArtifact | null> {
  let uploadStarted = false
  const shouldTurnOnSharing =
    turnOnSharing || sharingTurnedOnForShare || pendingSharingRollback !== null
  try {
    // Why first and once: the click captures what is shared; a sign-in or retry must not re-read it.
    const created = await createRequest()
    const request = validateArtifactPublishRequest('notice' in created ? created.request : created)
    if (isAbandoned()) {
      return null
    }
    if ('notice' in created && hold) {
      hold({ request, notice: created.notice })
      return null
    }
    if (!(await ensureArtifactAccountConnected()) || isAbandoned() || teamBlocksSharing()) {
      return null
    }
    for (let attempt = 0; attempt < 2; attempt += 1) {
      while (pendingSharingRollback) {
        await pendingSharingRollback
      }
      if (isAbandoned() || teamBlocksSharing()) {
        return null
      }
      let clipboardIsOurs: () => boolean
      let result: ArtifactCloudOperation<ArtifactPublishResult>
      sharingHolders += 1
      try {
        if (
          shouldTurnOnSharing &&
          useAppStore.getState().settings?.artifactSharingEnabled !== true
        ) {
          sharingTurnedOnForShare = true
          await useAppStore.getState().updateSettingsOrThrow({ artifactSharingEnabled: true })
          if (isAbandoned() || teamBlocksSharing()) {
            return null
          }
        }
        uploadStarted = true
        onUploadingChange(true)
        // Reserved after sign-in, whose own link may be copied; a copy made during the upload wins.
        clipboardIsOurs = beginAsyncClipboardCopy()
        result = await callRuntimeRpc(LOCAL_RUNTIME, 'artifacts.publish', request)
        if (result.status === 'ok') {
          sharingTurnedOnForShare = false
        } else {
          uploadStarted = false
          onUploadingChange(false)
        }
      } finally {
        sharingHolders -= 1
        if (sharingHolders === 0) {
          await turnSharingBackOff()
        }
      }
      if (result.status === 'ok') {
        const { change, item } = result.value
        const { shareUrl } = item
        const copied =
          clipboardIsOurs() && (await copyArtifactLink(shareUrl, { showSuccessToast: false }))
        // The popover already says so while it is still there to say it.
        if (isAbandoned()) {
          showArtifactPublishedToast(result.value, request.fileName, copied)
        }
        return { shareUrl, change, copied }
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
      // A share left behind mid-upload must not open a browser sign-in on its own.
      const leftBehind = isAbandoned()
      if (attempt === 0 && !leftBehind) {
        const reconnected = await connectArtifactAccount()
        if (isAbandoned() || (reconnected && teamBlocksSharing())) {
          return null
        }
        if (reconnected) {
          continue
        }
      }
      toast.error(
        translate(
          'auto.components.artifacts.artifact-publish-flow.bba20daa6d',
          'Sign in to Orca and try again.'
        ),
        leftBehind ? { description: request.fileName } : undefined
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
    if (isAbandoned() && !uploadStarted) {
      return null
    }
    toast.error(
      translate(
        'auto.components.artifacts.artifact-publish-flow.54b1805328',
        'Could not share artifact'
      ),
      error instanceof ArtifactPublishPreparationError
        ? { description: artifactPreparationErrorDescription(error.code) }
        : error instanceof Error && error.message.includes(ARTIFACT_PUBLICATION_CONFLICT_CODE)
          ? {
              description: translate(
                'auto.components.artifacts.publicationConflict',
                'This file already has a saved publication. Manage the existing copy before publishing again.'
              )
            }
          : // The desktop already wrote the limit and its reset time into the message.
            error instanceof RuntimeRpcCallError && error.code === ARTIFACT_RATE_LIMITED_CODE
            ? { description: error.message }
            : undefined
    )
  }
  return null
}

/** Sharing also lets agents publish, so it stays on only if the sharer got their link. */
async function turnSharingBackOff(): Promise<void> {
  if (!sharingTurnedOnForShare) {
    return
  }
  sharingTurnedOnForShare = false
  pendingSharingRollback = useAppStore
    .getState()
    .updateSettingsOrThrow({ artifactSharingEnabled: false })
    .catch((error) => {
      console.error('Failed to turn artifact sharing back off:', error)
    })
    .finally(() => {
      pendingSharingRollback = null
    })
  await pendingSharingRollback
}

/** The team is only known once signed in; the popover then shows its notice. */
function teamBlocksSharing(): boolean {
  return isOrcaCloudTeamFeatureBlocked(
    useAppStore.getState().orcaProfileAuthStatus,
    ORCA_CLOUD_TEAM_POLICY_FLAGS.artifactSharing
  )
}

async function ensureArtifactAccountConnected(): Promise<boolean> {
  return (
    useAppStore.getState().orcaProfileAuthStatus?.state === 'connected' || connectArtifactAccount()
  )
}

function connectArtifactAccount(): Promise<boolean> {
  pendingSignIn ??= useAppStore
    .getState()
    .connectCurrentOrcaProfile()
    .then((result) => result?.status === 'connected')
    .finally(() => {
      pendingSignIn = null
    })
  return pendingSignIn
}

function showArtifactPublishedToast(
  result: ArtifactPublishResult,
  fileName: string,
  copied: boolean
): void {
  toast.success(
    result.change === 'created'
      ? translate('auto.components.artifacts.artifact-publish-flow.430019efd0', 'Artifact shared')
      : translate('auto.components.artifacts.artifact-publish-flow.2fc727c831', 'Artifact updated'),
    {
      // Names the file: by now the sharer may be looking at another one.
      description: copied
        ? `${fileName} · ${translate('auto.components.artifacts.copySuccess', 'Artifact link copied')}`
        : fileName
    }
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

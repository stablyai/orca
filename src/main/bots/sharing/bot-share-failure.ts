// Sanitized diagnostic logging and error classification for bot-share receive and publish flows.
import { BOT_SHARE_ERRORS } from '../../../shared/bots/sharing/bot-share-errors'
import { OrcaCloudRequestError } from '../../orca-profiles/cloud-auth/profile-cloud-request-error'
import {
  SKILL_CLOUD_UNCODED_ERROR,
  SkillCloudRequestError
} from '../../skills/cloud/skill-cloud-request-error'

export type BotShareFetchStep = 'resolve' | 'download' | 'unpack'
export type BotShareUploadStep = 'upload-init' | 'upload' | 'finalize'
export type BotSharePublishStep =
  | 'note'
  | 'lookup'
  | BotShareUploadStep
  | 'share'
  | 'update'
  | 'release'
export type BotShareFailureStep = BotShareFetchStep | BotSharePublishStep

const SAFE_SERVER_CODE_RE = /^[a-z][a-z0-9_]{1,63}$/
const SAFE_CODE_RE = /^(?:bot|skill)[-_][a-z0-9_-]{1,64}$/
const SAFE_ERRNO_RE = /^[A-Z][A-Z0-9_]{2,48}$/
const NET_ERROR_RE = /\b(net::ERR_[A-Z0-9_]+)\b/
const UNREACHABLE_ERRNO_RE =
  /^(?:ECONN|ENOTFOUND|ETIMEDOUT|EAI_|EHOST|ENET|EPIPE|ERR_TLS_|ERR_SSL_|ERR_CERT_|CERT_|UND_ERR_|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_VERIFY_LEAF_SIGNATURE)/
const EXISTING_SHARE_ERROR_CODES: ReadonlySet<string> = new Set(Object.values(BOT_SHARE_ERRORS))
const SIZE_REFUSALS = new Set([
  'skill_package_compressed_size_limit',
  'skill_package_expanded_size_limit',
  'skill_package_total_size_limit',
  'skill_package_storage_quota_exceeded'
])

/** The refusals the owner can act on, as share codes; anything else stays as the cloud sent it. */
export function botShareCloudRefusal(error: unknown): unknown {
  if (!(error instanceof SkillCloudRequestError)) {
    return error
  }
  // Every bot route names its 404s, so an unnamed one is a cloud without bot routes registered.
  if (
    error.code === 'skill_package_bot_sharing_disabled' ||
    (error.statusCode === 404 && error.code === SKILL_CLOUD_UNCODED_ERROR)
  ) {
    return new Error(BOT_SHARE_ERRORS.unavailable)
  }
  if (error.code === 'skill_package_bot_avatar_invalid') {
    return new Error(BOT_SHARE_ERRORS.avatarRefused)
  }
  return SIZE_REFUSALS.has(error.code) ? new Error(BOT_SHARE_ERRORS.tooLarge) : error
}

function errnoOf(error: unknown): string | null {
  for (const candidate of [error, error instanceof Error ? error.cause : null]) {
    if (candidate && typeof candidate === 'object' && 'code' in candidate) {
      const { code } = candidate
      if (typeof code === 'string' && SAFE_ERRNO_RE.test(code)) {
        return code
      }
    }
  }
  return null
}

function statusCodeOf(error: unknown): number | null {
  if (!error || typeof error !== 'object' || !('statusCode' in error)) {
    return null
  }
  return typeof error.statusCode === 'number' && Number.isInteger(error.statusCode)
    ? error.statusCode
    : null
}

function isTransientHttpStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || status >= 500
}

function isUnreachableTransportError(error: Error): boolean {
  const { message } = error
  const errno = errnoOf(error)
  return (
    message === 'skill-cloud-request-timeout' ||
    error.name === 'AbortError' ||
    error.name === 'TimeoutError' ||
    message === 'fetch failed' ||
    message === 'Failed to fetch' ||
    message === 'Proxy settings are invalid' ||
    NET_ERROR_RE.test(message) ||
    (errno !== null && UNREACHABLE_ERRNO_RE.test(errno))
  )
}

/** Step plus allowlisted HTTP status or code only; never URLs, tokens, paths, or bot contents. */
export function botShareFailureLogDetail(step: BotShareFailureStep, error: unknown): string {
  if (error instanceof SkillCloudRequestError) {
    const code =
      error.code !== SKILL_CLOUD_UNCODED_ERROR && SAFE_SERVER_CODE_RE.test(error.code)
        ? ` code=${error.code}`
        : ''
    return `step=${step} status=${error.statusCode}${code}`
  }
  if (error instanceof OrcaCloudRequestError) {
    const code =
      error.errorCode && SAFE_SERVER_CODE_RE.test(error.errorCode) ? ` code=${error.errorCode}` : ''
    return `step=${step} status=${error.statusCode}${code}`
  }
  const message = error instanceof Error ? error.message : ''
  const status = statusCodeOf(error)
  const statusPart = status !== null ? ` status=${status}` : ''
  const code =
    NET_ERROR_RE.exec(message)?.[1] ??
    errnoOf(error) ??
    (SAFE_CODE_RE.test(message) ? message : null) ??
    (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')
      ? error.name
      : 'unknown')
  return `step=${step}${statusPart} code=${code}`
}

type ReceiveFailure = 'unreachable' | 'newerSchema' | 'packageInvalid'

const RECEIVE_FAILURE_ENGLISH: Record<ReceiveFailure, string> = {
  unreachable: "Couldn't reach Orca Cloud. Check your connection and try again.",
  newerSchema: 'Update Orca to open this shared bot.',
  packageInvalid: "This shared bot couldn't be opened. Ask the person who shared it for a new link."
}

/** Clients find the code anywhere in the message; phones too old to know it show the message as is. */
function receiveFailure(failure: ReceiveFailure): Error {
  return new Error(`${RECEIVE_FAILURE_ENGLISH[failure]} (${BOT_SHARE_ERRORS[failure]})`)
}

/** Classifies receive-only failures into share error codes; leaves existing codes and unknown errors alone. */
export function classifyBotShareReviewFailure(error: unknown): unknown {
  if (error instanceof SkillCloudRequestError) {
    return isTransientHttpStatus(error.statusCode) ? receiveFailure('unreachable') : error
  }
  if (!(error instanceof Error)) {
    return error
  }
  const { message } = error
  if (message === BOT_SHARE_ERRORS.newerSchema) {
    return receiveFailure('newerSchema')
  }
  if (message === BOT_SHARE_ERRORS.unavailable) {
    return error
  }
  if (message === 'skill-download-transport-failed') {
    const status = statusCodeOf(error)
    return status !== null && status >= 400 && status < 500 && !isTransientHttpStatus(status)
      ? receiveFailure('packageInvalid')
      : receiveFailure('unreachable')
  }
  if (isUnreachableTransportError(error)) {
    return receiveFailure('unreachable')
  }
  if (
    message.startsWith('bot-package-') ||
    (message.startsWith('skill-package-') && message !== 'skill-package-extraction-write-failed') ||
    message.startsWith('skill-bundle-') ||
    (message.startsWith('skill-download-') &&
      message !== 'skill-download-write-failed' &&
      message !== 'skill-download-cancelled') ||
    message === 'skill-path-escape' ||
    message === 'skill-case-collision'
  ) {
    return receiveFailure('packageInvalid')
  }
  return error
}

/** Classifies publish/update transient and transport failures into share error codes; leaves existing codes and unknown errors alone. */
export function classifyBotSharePublishFailure(error: unknown): unknown {
  if (error instanceof SkillCloudRequestError || error instanceof OrcaCloudRequestError) {
    return isTransientHttpStatus(error.statusCode) ? new Error(BOT_SHARE_ERRORS.unreachable) : error
  }
  if (!(error instanceof Error)) {
    return error
  }
  const { message } = error
  if (EXISTING_SHARE_ERROR_CODES.has(message)) {
    return error
  }
  if (message === 'skill-cloud-upload-failed') {
    const status = statusCodeOf(error)
    return status === null || isTransientHttpStatus(status)
      ? new Error(BOT_SHARE_ERRORS.unreachable)
      : error
  }
  if (message === 'skill-cloud-upload-timeout' || isUnreachableTransportError(error)) {
    return new Error(BOT_SHARE_ERRORS.unreachable)
  }
  return error
}

// The renderer's one door to Orca Cloud Bots: main holds the bots token and speaks C1.
import type {
  CloudBotsFailure,
  RendererCloudBotsOp,
  CloudBotsParams,
  CloudBotsResult,
  CloudBotsValue
} from '../../../../shared/cloud-bots-ipc/cloud-bots-ipc-contract'
import type { Translate } from '@/i18n/use-translate'
import { createNonSecureContextUuid } from '../../../../shared/identifiers/non-secure-context-uuid'

const NO_BRIDGE: CloudBotsFailure = { code: 'not_available', status: null }

export function cloudBotsCall<K extends RendererCloudBotsOp>(
  op: K,
  params: CloudBotsParams<K>,
  /** `callId` lets `cloudBotsCancel` abort it, e.g. a long poll nobody shows any more. */
  options?: { callId?: string }
): Promise<CloudBotsResult<CloudBotsValue<K>>> {
  const api = window.api.cloudBots
  return api ? api.call(op, params, options) : Promise.resolve({ ok: false, error: NO_BRIDGE })
}

/** Aborts a call made with this `callId`; quiet, and a no-op once it has answered. */
export function cloudBotsCancel(callId: string): void {
  void window.api.cloudBots?.cancel(callId).catch(() => {})
}

/** One idempotency key per user action; a retry of that action sends the same one. */
export function newCloudBotsRequestId(): string {
  return createNonSecureContextUuid()
}

/** `{v, requestId}` for a mutation; pass the action's id again when retrying it. */
export function mutation(requestId: string = newCloudBotsRequestId()): {
  v: 1
  requestId: string
} {
  return { v: 1, requestId }
}

/** What an inline error says. The server's own words win for server codes; local codes get ours. */
export function cloudBotsFailureCopy(failure: CloudBotsFailure, t: Translate): string {
  const { code } = failure
  if (code === 'signed_out' || code === 'unauthenticated') {
    return t('cloudBots.error.signedOut', 'Sign in to Orca to use Orca Cloud bots.')
  }
  if (code === 'not_available') {
    return t('cloudBots.error.notAvailable', 'Orca Cloud bots aren’t on for this team.')
  }
  if (code === 'unreachable') {
    return t('cloudBots.error.unreachable', 'Can’t reach Orca Cloud. Check your connection.')
  }
  if (code === 'team_required') {
    return t('cloudBots.error.teamRequired', 'Switch to a team to use Orca Cloud bots.')
  }
  if (code === 'mfa_required') {
    return t(
      'cloudBots.error.mfa',
      'Your team requires two-step sign-in. Set it up in your Orca account first.'
    )
  }
  if (code === 'admins_only') {
    return t('cloudBots.error.adminsOnly', 'Only team admins can do this.')
  }
  if (code === 'not_found' && !failure.message) {
    return t('cloudBots.error.notFound', 'Not found on Orca Cloud, or not available there yet.')
  }
  if (code === 'unavailable' && failure.reason === 'not_available') {
    return t('cloudBots.error.notAvailableYet', 'Not available on Orca Cloud yet.')
  }
  // C1's `taken_over` (409); older connectors say `takeover_conflict` with that reason.
  if (code === 'taken_over' || (code === 'takeover_conflict' && failure.reason === 'taken_over')) {
    return t('cloudBots.error.takenOver', 'Someone has taken over this workspace.')
  }
  if (code === 'admission_closed' && failure.reason === 'admission_drain') {
    return t('cloudBots.error.paused', 'The bot is paused.')
  }
  if (code === 'invalid_request' && failure.reason === 'not_published_task') {
    return t(
      'cloudBots.error.notPublishedTask',
      'Changes go to the task with the open pull request. Reload to see the latest run.'
    )
  }
  if (code === 'invalid_params') {
    return t('cloudBots.error.invalid', 'Something went wrong. Try again.')
  }
  return failure.message ?? t('cloudBots.error.unknown', 'Orca Cloud refused the request.')
}

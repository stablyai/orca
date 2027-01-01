import type { ConnectorActErrorCode } from '#shared/connector-action-contract'
import {
  CONNECTOR_SOURCE_NAMES,
  type ConnectorSource
} from '#shared/connectors/external-conversation-link'
import {
  hostNotSignedIn,
  serverSignInSteps,
  type OrcaSignInServer
} from '#shared/bots/hosts/host-orca-sign-in'
import type { ExternalConversationSeam } from '../../../../external-conversations/external-conversation-seam'
import { localReplyAccount } from '../../../../external-conversations/local-connector-replies'

/** A refusal whose code the CLI reads and whose message a bot can act on. */
export class ConnectorActError extends Error {
  constructor(
    readonly code: ConnectorActErrorCode,
    message: string
  ) {
    super(message)
  }
}

/** A local connector's chat takes only some of `bot reply`; null for any other chat. */
export function localConnectorTextOnly(
  runtime: {
    parts: {
      bots: {
        getExternalConversationSeam(): Pick<ExternalConversationSeam, 'replyTarget'> | null
      }
    }
  },
  paneKey: string
): ConnectorActError | null {
  const key = runtime.parts.bots.getExternalConversationSeam()?.replyTarget(paneKey)?.key
  return key && localReplyAccount(key) ? localTextOnlyRefusal(key.source) : null
}

export function localTextOnlyRefusal(source: ConnectorSource): ConnectorActError {
  const isTelegram = source === 'telegram'
  return new ConnectorActError(
    'local_connector_text_only',
    `Nothing was posted: in ${CONNECTOR_SOURCE_NAMES[source]}, \`orca bot reply\` takes --text and --file${isTelegram ? ', or --text with --choice' : ''}. Cards, ${isTelegram ? '' : 'buttons, '}reactions and line notes work in Slack, GitHub and Linear.`
  )
}

/** The host signed out of Orca, for the bot to relay: a headless server names itself and how it signs in. */
export function signedOutError(host: {
  server: OrcaSignInServer
  botName: string
}): ConnectorActError {
  const steps = serverSignInSteps(host.server, host.botName, 'bot')
  return new ConnectorActError(
    'connector_not_connected',
    steps
      ? `${hostNotSignedIn(host.server)}, so it can't reach Orca Cloud. ${steps} Then try again.`
      : `${hostNotSignedIn(host.server)}: sign in to Orca Cloud on this computer, then try again.`
  )
}

/** A cloud failure in words; only an answer that never came is "didn't answer". */
export function actFailure(
  verb: string,
  ref: string | undefined,
  failure: { status: number | null; error: string | null; sessionRefused?: true },
  host: { server: OrcaSignInServer; botName: string }
): ConnectorActError {
  if (failure.sessionRefused || (failure.status === 401 && failure.error === 'signed_out')) {
    return signedOutError(host)
  }
  if (failure.status === null || failure.status >= 500 || failure.status === 429) {
    if (verb === 'set') {
      return new ConnectorActError(
        'connector_set_unknown',
        `Orca Cloud didn't answer, so the change may have been made. Read ${ref ?? 'the issue'} before trying again.`
      )
    }
    if (verb === 'post' || verb === 'attach' || verb === 'reply') {
      return new ConnectorActError(
        'connector_post_unknown',
        `Orca Cloud didn't answer, so the ${verb === 'post' ? 'post' : 'file'} may have gone. Read ${ref ?? (verb === 'reply' ? 'the thread that woke you' : 'the place')} before trying again.`
      )
    }
    if (verb === 'canvas' || verb === 'list') {
      return new ConnectorActError(
        'connector_post_unknown',
        `Orca Cloud didn't answer, so the ${verb} may have been created. Check ${ref ?? 'the channel'} before trying again.`
      )
    }
    return new ConnectorActError(
      'connector_unavailable',
      verb === 'edit' || verb === 'delete'
        ? `Orca Cloud didn't answer, so the ${verb} may have gone through. Read ${ref ?? 'the message'} before trying again.`
        : "Orca Cloud didn't answer; nothing was done. Try again in a moment."
    )
  }
  if (failure.status === 404 && failure.error === 'unknown_bot') {
    return new ConnectorActError(
      'bot_not_in_cloud',
      "This bot isn't on Orca Cloud from this machine yet: connect it to Slack, Linear or GitHub, or wait a moment after connecting it."
    )
  }
  const reason = failure.error ?? `HTTP ${failure.status}`
  return failure.status === 400
    ? new ConnectorActError(
        'connector_invalid_request',
        `Orca Cloud refused the request (${reason}).`
      )
    : new ConnectorActError('connector_refused', `Orca Cloud refused it (${reason}).`)
}

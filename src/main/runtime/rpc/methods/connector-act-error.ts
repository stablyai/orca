import type {
  ConnectorActErrorCode,
  ConnectorActionArgs
} from '../../../../shared/connector-action-contract'
import {
  CONNECTOR_CLOUD_POST_CARD_FEATURE,
  CONNECTOR_CLOUD_REPLY_CARD_FEATURE,
  CONNECTOR_CLOUD_REPLY_CHOICES_FEATURE,
  CONNECTOR_CLOUD_REPLY_CHOICES_REF_FEATURE
} from '../../../../shared/connector-cloud-features'
import {
  CONNECTOR_SOURCE_NAMES,
  type ConnectorSource
} from '../../../../shared/connectors/external-conversation-link'
import type { ExternalConversationSeam } from '../../../external-conversations/external-conversation-seam'
import { localReplyAccount } from '../../../external-conversations/local-connector-replies'
import { LOCAL_CONNECTOR_CAPABILITIES } from '../../../local-connectors/capabilities'

/** A refusal whose code the CLI reads and whose message a bot can act on. */
export class ConnectorActError extends Error {
  constructor(
    readonly code: ConnectorActErrorCode,
    message: string
  ) {
    super(message)
  }
}

export function requireCardCapability(
  proactive: boolean,
  features: ReadonlySet<string> | null
): void {
  const feature = proactive ? CONNECTOR_CLOUD_POST_CARD_FEATURE : CONNECTOR_CLOUD_REPLY_CARD_FEATURE
  if (!features?.has(feature)) {
    throw proactive
      ? new ConnectorActError(
          'cloud_lacks_post_card',
          "This connector service doesn't support cards on `orca slack post` yet. Nothing was posted."
        )
      : new ConnectorActError(
          'cloud_lacks_reply_card',
          "Orca Cloud can't post cards yet; nothing was posted. Put it in --text instead."
        )
  }
}

export function requireChoicesCapability(
  args: Pick<ConnectorActionArgs, 'choices' | 'clearChoices'>,
  features: ReadonlySet<string> | null
): void {
  if (args.choices && !features?.has(CONNECTOR_CLOUD_REPLY_CHOICES_FEATURE)) {
    throw new ConnectorActError(
      'cloud_lacks_reply_choices',
      "Orca Cloud can't put buttons on a reply yet; nothing was posted. List the options in --text and ask them to answer in words."
    )
  }
  if (args.clearChoices && !features?.has(CONNECTOR_CLOUD_REPLY_CHOICES_REF_FEATURE)) {
    throw new ConnectorActError(
      'cloud_lacks_reply_choices',
      "Orca Cloud can't clear reply buttons on edit yet."
    )
  }
}

/** A local connector's chat takes `bot reply --text` only; null for any other chat. */
export function localConnectorTextOnly(
  runtime: { getExternalConversationSeam(): Pick<ExternalConversationSeam, 'replyTarget'> | null },
  paneKey: string
): ConnectorActError | null {
  const key = runtime.getExternalConversationSeam()?.replyTarget(paneKey)?.key
  return key && localReplyAccount(key) ? localTextOnlyRefusal(key.source) : null
}

export function localTextOnlyRefusal(source: ConnectorSource): ConnectorActError {
  const supportsFiles =
    (source === 'lark' || source === 'telegram' || source === 'imessage') &&
    LOCAL_CONNECTOR_CAPABILITIES[source].fileOut !== null
  return new ConnectorActError(
    'local_connector_text_only',
    supportsFiles
      ? `Nothing was posted: in ${CONNECTOR_SOURCE_NAMES[source]}, \`orca bot reply\` takes --text and --file. Cards, buttons, reactions and line notes work in Slack, GitHub and Linear.`
      : `Nothing was posted: in ${CONNECTOR_SOURCE_NAMES[source]}, \`orca bot reply\` takes only --text. Files, cards, buttons, reactions and line notes work in Slack, GitHub and Linear.`
  )
}

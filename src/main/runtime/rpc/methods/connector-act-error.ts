import type { ConnectorActErrorCode } from '../../../../shared/connector-action-contract'
import {
  CONNECTOR_CLOUD_POST_CARD_FEATURE,
  CONNECTOR_CLOUD_REPLY_CARD_FEATURE
} from '../../../../shared/connector-cloud-features'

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

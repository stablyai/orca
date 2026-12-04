import { CONNECT_ACCOUNT_CHANGED } from '../../../../shared/connectors/connector-cloud-contract'
import { RemoteRuntimeClientError } from '../../../../shared/remote-runtime/remote-runtime-client-error'
import type { RuntimeRequestGuard } from '../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'

/** Check the desktop account when the transport is about to send the request. */
export function guardPairedSlackSetupDispatch(
  expectedAccountId: string,
  readDesktopConnectorAccount: () => string | null
): RuntimeRequestGuard {
  return async () => () => {
    if (readDesktopConnectorAccount() !== expectedAccountId) {
      throw new RemoteRuntimeClientError(
        CONNECT_ACCOUNT_CHANGED,
        'The desktop Orca account changed before Slack setup was sent.'
      )
    }
  }
}

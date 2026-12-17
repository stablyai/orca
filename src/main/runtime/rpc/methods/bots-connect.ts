// `bots.connect.*`: "Connect Linear" / "Connect GitHub" in one trip, run on this host as its own Orca
// account. The client opens the page this answers (for a server, in the server's own browser session,
// so the return reaches this host's loopback), then waits here for the trip's end.
import {
  ConnectorConnectCancel,
  ConnectorConnectRedeemParams,
  ConnectorConnectStart,
  ConnectorConnectWait
} from '../../../../shared/rpc-contract/bots-connector-setup-params'
import {
  cancelConnectorConnect,
  redeemConnectorFallback
} from '../../../connector-cloud/connector-connect'
import {
  startConnectorTrip,
  waitConnectorTrip
} from '../../../connector-cloud/connector-connect-trips'
import { keepConnectedLinearLogin } from '../../../linear/accounts/linear-login-store'
import { CONNECTOR_CONNECT_CODE_PATTERN } from '../../../../../cloud/packages/connector-contract/src/connect-messages'
import type { ConnectorConnectSource } from '../../../../shared/connectors/connector-cloud-contract'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../core'
import { requireTeamSharing } from './bots-caller-gates'
import { withHostCloudClient } from './bots-slack'

function hostKnownAccount(context: RpcContext): string | null | undefined {
  const cloud = context.runtime.getConnectorCloud()
  return typeof cloud?.knownAccount === 'function' ? cloud.knownAccount() : undefined
}

function assertConnectSourceAllowed(source: ConnectorConnectSource): void {
  if (source === 'slack') {
    requireTeamSharing()
  }
}

// Linear's link hands the linked user's own sign-in to this host, which keeps it.
const keepLogin = (source: ConnectorConnectSource) =>
  source === 'linear' ? keepConnectedLinearLogin : undefined

export const BOT_CONNECT_METHODS = [
  defineMethod({
    name: 'bots.connect.start',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: ConnectorConnectStart,
    handler: async ({ source, switchAccount, addAccess, returnTo, clientLoopback }, context) => {
      assertConnectSourceAllowed(source)
      const account = hostKnownAccount(context)
      return withHostCloudClient(context, (client) =>
        startConnectorTrip(source, client, {
          switchAccount,
          keepLogin: keepLogin(source),
          ...(source === 'github' && addAccess ? { addAccess } : {}),
          ...(returnTo ? { returnTo } : {}),
          ...(returnTo === 'client' && clientLoopback ? { clientLoopback } : {}),
          ...(account !== undefined ? { account } : {})
        })
      )
    }
  }),
  defineMethod({
    name: 'bots.connect.wait',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: ConnectorConnectWait,
    handler: async ({ tripId }, context) => waitConnectorTrip(tripId, context.signal)
  }),
  defineMethod({
    name: 'bots.connect.cancel',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: ConnectorConnectCancel,
    handler: async ({ source }) => {
      assertConnectSourceAllowed(source)
      cancelConnectorConnect(source)
      return { cancelled: true }
    }
  }),
  defineMethod({
    name: 'bots.connect.redeem',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: ConnectorConnectRedeemParams,
    handler: async ({ source, result, tripId }, context) => {
      assertConnectSourceAllowed(source)
      if (!CONNECTOR_CONNECT_CODE_PATTERN.test(result)) {
        throw new InvalidArgumentError('That is not an Orca connect link.')
      }
      return withHostCloudClient(context, (client) =>
        redeemConnectorFallback(source, client, result, keepLogin(source), {
          ...(tripId !== undefined ? { tripId } : {}),
          readCurrentAccount: () => hostKnownAccount(context)
        })
      )
    }
  })
]

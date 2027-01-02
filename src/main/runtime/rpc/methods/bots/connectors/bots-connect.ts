// `bots.connect.*`: "Connect Linear" / "Connect GitHub" in one trip, run on this host as its own Orca
// account. The client opens the page this answers (for a server, in the server's own browser session,
// so the return reaches this host's loopback), then waits here for the trip's end.
import {
  ConnectorConnectCancel,
  ConnectorConnectRedeemParams,
  ConnectorConnectStart,
  ConnectorConnectWait
} from '#shared/rpc-contract/bots-connector-setup-params'
import {
  cancelConnectorConnect,
  redeemConnectorFallback
} from '../../../../../connector-cloud/connector-connect'
import {
  isNewestConnectorTrip,
  startConnectorTrip,
  waitConnectorTrip
} from '../../../../../connector-cloud/connector-connect-trips'
import {
  UNREADABLE_ANSWER,
  type ConnectorFailure
} from '../../../../../connector-cloud/connector-cloud-request'
import { keepConnectedLinearLogin } from '../../../../../linear/accounts/linear-login-store'
import { CONNECTOR_CONNECT_CODE_PATTERN } from '../../../../../../../cloud/packages/connector-contract/src/connect-messages'
import {
  CONNECT_ACCOUNT_CHANGED,
  type ConnectorConnectSource
} from '#shared/connectors/connector-cloud-contract'
import { CONNECTOR_CLOUD_SLACK_OWNER_SIGN_IN_FEATURE } from '#shared/connector-cloud-features'
import {
  BOT_SLACK_DESKTOP_ERRORS,
  BOT_SLACK_SIGN_IN_OFF,
  type BotSlackResult
} from '#shared/connector-bot-slack-contract'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../../../core'
import { teamSharingOn } from '../../../../../bots/team-share/team-sharing-switch'
import { requireTeamSharing } from '../access/caller-gates'
import { withHostCloudClient } from './bots-slack'
import { teamsRedeem } from './bots-teams'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

function assertConnectSourceAllowed(source: ConnectorConnectSource, context: RpcContext): void {
  if (source === 'teams' && context.callerScope?.kind === 'mobile') {
    throw new InvalidArgumentError('A phone can’t set up Teams.')
  }
  if (source === 'slack') {
    requireTeamSharing()
  }
}

/** Runs only on a cloud that holds a Slack sign-in to whom it is for: an older one links anybody. */
async function withSlackOwnerSignIn<T>(
  context: RpcContext,
  run: (accountChanged: () => ConnectorFailure | undefined) => Promise<BotSlackResult<T>>,
  expectedAccountId?: string
): Promise<BotSlackResult<T>> {
  // The list to undo a link in is team sharing's too.
  if (!teamSharingOn()) {
    return { ok: false, error: BOT_SLACK_SIGN_IN_OFF }
  }
  context.runtime.parts.bots.records.assertEnabled()
  const cloud = context.runtime.parts.bots.getConnectorCloud()
  const account = cloud?.signedInAccount() ?? null
  if (!cloud || account === null) {
    return { ok: false, error: BOT_SLACK_DESKTOP_ERRORS.signedOut }
  }
  const expected = expectedAccountId ?? account
  const accountChanged = () =>
    cloud.signedInAccount() === expected
      ? undefined
      : { ...UNREADABLE_ANSWER, error: CONNECT_ACCOUNT_CHANGED }
  return cloud.withConnection(
    async () => {
      let features = cloud.cloudFeatures()
      if (features && !features.has(CONNECTOR_CLOUD_SLACK_OWNER_SIGN_IN_FEATURE)) {
        // Switched on since the last hello: the button in Slack is there before this computer's turn to hear of it.
        const heard = cloud.hasActiveHello() && (await cloud.refreshCloudFeatures())
        features = heard ? cloud.cloudFeatures() : null
      }
      if (accountChanged()) {
        return { ok: false, error: CONNECT_ACCOUNT_CHANGED }
      }
      if (!features) {
        return { ok: false, error: BOT_SLACK_DESKTOP_ERRORS.unreachable }
      }
      return features.has(CONNECTOR_CLOUD_SLACK_OWNER_SIGN_IN_FEATURE)
        ? run(accountChanged)
        : { ok: false, error: BOT_SLACK_SIGN_IN_OFF }
    },
    { temporary: true, attended: true }
  )
}

// Linear's link hands the linked user's own sign-in to this host, which keeps it.
const keepLogin = (source: ConnectorConnectSource) =>
  source === 'linear' ? keepConnectedLinearLogin : undefined

export const BOT_CONNECT_METHODS = [
  defineMethod({
    name: 'bots.connect.start',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'accountWide' },
    params: ConnectorConnectStart,
    handler: async (
      {
        source,
        switchAccount,
        addAccess,
        returnTo,
        clientLoopback,
        slackPerson,
        expectedAccountId
      },
      context
    ): Promise<RpcResultByMethod['bots.connect.start']> => {
      const heldTo = source === 'slack' ? slackPerson : undefined
      if (!heldTo) {
        assertConnectSourceAllowed(source, context)
      }
      const start = (accountChanged?: () => ConnectorFailure | undefined) =>
        withHostCloudClient(context, (client) =>
          startConnectorTrip(
            source,
            heldTo
              ? {
                  ...client,
                  // It can wait for another start and for a token: checked again as it is taken up and sent.
                  startConnect: async (of, options) =>
                    accountChanged?.()
                      ? { ok: false, error: CONNECT_ACCOUNT_CHANGED }
                      : await client.startConnect(of, {
                          ...options,
                          slackPerson: heldTo,
                          beforeSend: accountChanged
                        })
                }
              : client,
            {
              switchAccount,
              keepLogin: keepLogin(source),
              ...(source === 'github' && addAccess ? { addAccess } : {}),
              ...(returnTo ? { returnTo } : {}),
              ...(returnTo === 'client' && clientLoopback ? { clientLoopback } : {})
            }
          )
        )
      return heldTo ? withSlackOwnerSignIn(context, start, expectedAccountId) : start()
    }
  }),
  defineMethod({
    name: 'bots.connect.wait',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'accountWide' },
    params: ConnectorConnectWait,
    handler: async ({ tripId }, context): Promise<RpcResultByMethod['bots.connect.wait']> =>
      waitConnectorTrip(tripId, context.signal)
  }),
  defineMethod({
    name: 'bots.connect.cancel',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'accountWide' },
    params: ConnectorConnectCancel,
    handler: async (
      { source, tripId },
      context
    ): Promise<RpcResultByMethod['bots.connect.cancel']> => {
      assertConnectSourceAllowed(source, context)
      if (tripId === undefined || isNewestConnectorTrip(source, tripId)) {
        cancelConnectorConnect(source)
      }
      return { cancelled: true }
    }
  }),
  defineMethod({
    name: 'bots.connect.redeem',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'accountWide' },
    params: ConnectorConnectRedeemParams,
    handler: async (
      { source, result },
      context
    ): Promise<RpcResultByMethod['bots.connect.redeem']> => {
      assertConnectSourceAllowed(source, context)
      if (!CONNECTOR_CONNECT_CODE_PATTERN.test(result)) {
        throw new InvalidArgumentError('That is not an Orca connect link.')
      }
      if (source === 'teams') {
        context.runtime.parts.bots.records.assertEnabled()
        return redeemConnectorFallback(source, teamsRedeem(context), result)
      }
      return withHostCloudClient(context, (client) =>
        redeemConnectorFallback(source, client, result, keepLogin(source))
      )
    }
  })
]

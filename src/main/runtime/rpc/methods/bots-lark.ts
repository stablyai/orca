// Host RPC methods for local Feishu/Lark setup, approval checks, people lookup, and disconnect.
import { randomUUID } from 'node:crypto'
import {
  BOT_LARK_OFF,
  type ConnectorLarkCheckApprovalResult,
  type ConnectorLarkDiagnosticsResult,
  type ConnectorLarkManualConnectResult,
  type ConnectorLarkPeopleResult,
  type ConnectorLarkQrPollResult,
  type ConnectorLarkQrStartResult,
  type ConnectorLarkResult,
  type ConnectorLarkState
} from '../../../../shared/connector-bot-lark-contract'
import {
  BotLarkAppId,
  BotLarkConnectManual,
  BotLarkDisconnect,
  BotLarkPeople,
  BotLarkQrSession,
  BotLarkStartQr
} from '../../../../shared/rpc-contract/bots-connector-setup-params'
import { larkConnectorOn } from '../../../lark/lark-switch'
import {
  beginLarkRegistration,
  pollLarkRegistration,
  type LarkRegistrationSession
} from '../../../lark/lark-register-client'
import { LarkRestClient } from '../../../lark/lark-rest-client'
import type { LarkHostService } from '../../../lark/lark-host-service'
import {
  clearLarkPairingCode,
  listLarkCandidatePeople,
  saveAndConnectLarkApp,
  toLarkAppStatus
} from '../../../lark/lark-setup-service'
import type { RpcContext } from '../core'
import { defineMethod } from '../core'

const qrSessions = new Map<string, { botId: string; session: LarkRegistrationSession }>()
const ok = <T>(value: T): ConnectorLarkResult<T> => ({ ok: true, value })
const fail = <T>(error: string): ConnectorLarkResult<T> => ({ ok: false, error })

async function withHost<T>(
  context: RpcContext,
  run: (host: LarkHostService) => Promise<ConnectorLarkResult<T>>
): Promise<ConnectorLarkResult<T>> {
  if (!larkConnectorOn() || !context.runtime.larkHost) {
    return fail(BOT_LARK_OFF)
  }
  return run(context.runtime.larkHost)
}

export const BOT_LARK_METHODS = [
  defineMethod({
    name: 'bots.lark.state',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: null,
    handler: (_params, ctx): Promise<ConnectorLarkResult<ConnectorLarkState>> =>
      withHost(ctx, async (host) => ok({ apps: (await host.listAppStates()).map(toLarkAppStatus) }))
  }),
  defineMethod({
    name: 'bots.lark.startQr',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotLarkStartQr,
    handler: ({ botId, region }, ctx): Promise<ConnectorLarkResult<ConnectorLarkQrStartResult>> =>
      withHost(ctx, async () => {
        const bot = ctx.runtime.bots.list().find((entry) => entry.id === botId)
        if (!bot) {
          return fail('bot_not_found')
        }
        try {
          const session = await beginLarkRegistration({ region, botName: bot.name })
          const sessionId = randomUUID()
          qrSessions.set(sessionId, { botId, session })
          return ok({
            sessionId,
            verificationUriComplete: session.verificationUriComplete,
            intervalSec: session.intervalSec,
            expiresAt: session.expiresAt,
            region: session.region
          })
        } catch (error) {
          return fail(error instanceof Error ? error.message : 'registration_failed')
        }
      })
  }),
  defineMethod({
    name: 'bots.lark.pollQr',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotLarkQrSession,
    handler: ({ sessionId }, ctx): Promise<ConnectorLarkResult<ConnectorLarkQrPollResult>> =>
      withHost<ConnectorLarkQrPollResult>(ctx, async (host) => {
        const pending = qrSessions.get(sessionId)
        if (!pending) {
          return ok({ status: 'expired' })
        }
        const polled = await pollLarkRegistration(pending.session)
        if (polled.status === 'domain_switched') {
          pending.session = { ...pending.session, region: polled.region }
          return ok(polled)
        }
        if (polled.status === 'pending') {
          return ok(polled)
        }
        qrSessions.delete(sessionId)
        if (polled.status !== 'completed') {
          return ok(polled)
        }
        const res = await saveAndConnectLarkApp(host, (id, u) => ctx.runtime.bots.update(id, u), {
          botId: pending.botId,
          appId: polled.clientId,
          appSecret: polled.clientSecret,
          region: polled.region,
          ownerOpenId: polled.ownerOpenId
        })
        return res.status === 'auth_error'
          ? ok({ status: 'error', error: res.error })
          : ok({
              status: res.status === 'pending_admin' ? 'pending_admin' : 'connected',
              app: res.app
            })
      })
  }),
  defineMethod({
    name: 'bots.lark.cancelQr',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotLarkQrSession,
    handler: ({ sessionId }, ctx): Promise<ConnectorLarkResult<undefined>> =>
      withHost(ctx, async () => {
        qrSessions.delete(sessionId)
        return ok(undefined)
      })
  }),
  defineMethod({
    name: 'bots.lark.connectManual',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotLarkConnectManual,
    handler: (params, ctx): Promise<ConnectorLarkResult<ConnectorLarkManualConnectResult>> =>
      withHost(ctx, async (host) => {
        try {
          const res = await saveAndConnectLarkApp(
            host,
            (id, u) => ctx.runtime.bots.update(id, u),
            params
          )
          if (res.status === 'auth_error') {
            return ok(res)
          }
          return res.status === 'pairing_needed' && res.pairingCode
            ? ok({ status: 'pairing_needed', app: res.app, pairingCode: res.pairingCode })
            : ok({
                status: res.status === 'pending_admin' ? 'pending_admin' : 'connected',
                app: res.app
              })
        } catch (error) {
          return fail(error instanceof Error ? error.message : 'connect_failed')
        }
      })
  }),
  defineMethod({
    name: 'bots.lark.completePairing',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotLarkAppId,
    handler: (
      { appId },
      ctx
    ): Promise<ConnectorLarkResult<{ paired: boolean; ownerOpenId?: string }>> =>
      withHost<{ paired: boolean; ownerOpenId?: string }>(ctx, async (host) => {
        const cred = await host.credentialStore.getApp(appId)
        if (!cred?.ownerOpenId) {
          return ok({ paired: false })
        }
        clearLarkPairingCode(appId)
        return ok({ paired: true, ownerOpenId: cred.ownerOpenId })
      })
  }),
  defineMethod({
    name: 'bots.lark.checkApproval',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotLarkAppId,
    handler: ({ appId }, ctx): Promise<ConnectorLarkResult<ConnectorLarkCheckApprovalResult>> =>
      withHost(ctx, async (host) => {
        const cred = await host.credentialStore.getApp(appId)
        if (!cred) {
          return fail('app_not_found')
        }
        const client =
          host.getRestClient(appId) ??
          new LarkRestClient({ appId: cred.appId, appSecret: cred.appSecret, region: cred.region })
        const probe = await client.probeAccess()
        await host.credentialStore.updateApp(appId, { groupMsgStatus: probe.groupMsgStatus })
        return ok({ status: probe.status, groupMsgStatus: probe.groupMsgStatus })
      })
  }),
  defineMethod({
    name: 'bots.lark.people',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotLarkPeople,
    handler: ({ appId, query }, ctx): Promise<ConnectorLarkResult<ConnectorLarkPeopleResult>> =>
      withHost(ctx, async (host) =>
        ok({ people: await listLarkCandidatePeople(host, appId, query) })
      )
  }),
  defineMethod({
    name: 'bots.lark.disconnect',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotLarkDisconnect,
    handler: ({ botId, appId }, ctx): Promise<ConnectorLarkResult<undefined>> =>
      withHost(ctx, async (host) => {
        clearLarkPairingCode(appId)
        await host.disconnectApp(appId, { deleteCredentials: true })
        await ctx.runtime.bots
          .update(botId, (saved) => ({
            larkApps: (saved.larkApps ?? []).filter((entry) => entry.appId !== appId)
          }))
          .catch(() => undefined)
        return ok(undefined)
      })
  }),
  defineMethod({
    name: 'bots.lark.exportDiagnostics',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotLarkAppId,
    handler: ({ appId }, ctx): Promise<ConnectorLarkResult<ConnectorLarkDiagnosticsResult>> =>
      withHost(ctx, async (host) => {
        const app = (await host.listAppStates()).find((entry) => entry.appId === appId)
        if (!app) {
          return fail('app_not_found')
        }
        const masked =
          app.appId.length > 8 ? `${app.appId.slice(0, 4)}****${app.appId.slice(-4)}` : 'cli_****'
        return ok({
          json: JSON.stringify(
            {
              region: app.region,
              platform: process.platform,
              appId: masked,
              wsState: app.wsState,
              wsHistory: app.wsHistory,
              apiErrors: app.apiErrors,
              groupMsgStatus: app.groupMsgStatus ?? 'unknown'
            },
            null,
            2
          )
        })
      })
  })
]

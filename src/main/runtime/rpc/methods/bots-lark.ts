// Host RPC methods for local Feishu/Lark setup, approval checks, people lookup, and disconnect.
import {
  BOT_LARK_OFF,
  type ConnectorLarkAppStatus,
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
import { LOCAL_CONNECTOR_CREDENTIALS_UNREADABLE } from '../../../../shared/connectors/local-connector-host-contract'
import { classifyLocalConnectorHostError } from '../../../connector-cloud/local-connector-host-lifecycle'
import {
  resolveLocalConnectorHost,
  runLocalHostMethod,
  runLocalSetupMethod,
  runWithRecoverableLocalHost
} from '../../../connector-cloud/local-connector-host-rpc'
import { larkConnectorOn } from '../../../lark/lark-switch'
import { buildLarkDiagnosticsBundle } from '../../../lark/lark-diagnostics'
import { LarkRestClient } from '../../../lark/lark-rest-client'
import type { LarkHostService } from '../../../lark/lark-host-service'
import { listLarkCandidatePeople } from '../../../lark/lark-people-directory'
import {
  connectManualLarkApp,
  finalizeRecoveredLarkManualConnect,
  refreshSavedLarkAppStatus
} from '../../../lark/lark-manual-connect'
import {
  cancelLarkQrSession,
  pollLarkQrSession,
  startLarkQrSession,
  toLarkAppStatus
} from '../../../lark/lark-setup-service'
import type { RpcContext } from '../core'
import { defineMethod } from '../core'

const ok = <T>(value: T): ConnectorLarkResult<T> => ({ ok: true, value })
const fail = <T>(error: string): ConnectorLarkResult<T> => ({ ok: false, error })

function larkAccessor(context: RpcContext) {
  return {
    offError: BOT_LARK_OFF,
    isEnabled: larkConnectorOn,
    getHost: () => context.runtime.larkHost,
    lifecycle: context.runtime.larkHostLifecycle
  }
}

const withHost = <T>(
  context: RpcContext,
  run: (host: LarkHostService) => Promise<ConnectorLarkResult<T>>
): Promise<ConnectorLarkResult<T>> => runLocalHostMethod(larkAccessor(context), run)

const withSetupHost = <T>(
  context: RpcContext,
  run: () => Promise<ConnectorLarkResult<T>>
): Promise<ConnectorLarkResult<T>> => runLocalSetupMethod(larkAccessor(context), run)

export const BOT_LARK_METHODS = [
  defineMethod({
    name: 'bots.lark.state',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: null,
    handler: async (_params, ctx): Promise<ConnectorLarkResult<ConnectorLarkState>> => {
      const resolved = await resolveLocalConnectorHost(larkAccessor(ctx), { ifConfigured: true })
      if (!resolved.ok) {
        return resolved
      }
      if (resolved.status === 'idle') {
        return ok({ apps: [] })
      }
      if (resolved.status !== 'ready') {
        return fail(LOCAL_CONNECTOR_CREDENTIALS_UNREADABLE)
      }
      try {
        return ok({ apps: (await resolved.host.listAppStates()).map(toLarkAppStatus) })
      } catch (error) {
        return fail(classifyLocalConnectorHostError(error))
      }
    }
  }),
  defineMethod({
    name: 'bots.lark.startQr',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotLarkStartQr,
    handler: ({ botId, region }, ctx): Promise<ConnectorLarkResult<ConnectorLarkQrStartResult>> =>
      withSetupHost(ctx, async () => {
        const bot = ctx.runtime.bots.list().find((entry) => entry.id === botId)
        return bot ? startLarkQrSession(botId, bot.name, region) : fail('bot_not_found')
      })
  }),
  defineMethod({
    name: 'bots.lark.pollQr',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotLarkQrSession,
    handler: ({ sessionId }, ctx): Promise<ConnectorLarkResult<ConnectorLarkQrPollResult>> =>
      runWithRecoverableLocalHost(
        larkAccessor(ctx),
        async (host, recovering) => {
          const result = await pollLarkQrSession(
            host,
            (id, u) => ctx.runtime.bots.update(id, u),
            sessionId,
            recovering ? { replaceUnreadable: true, deferConnect: true } : undefined
          )
          const recovered =
            recovering &&
            result.ok &&
            (result.value.status === 'connected' || result.value.status === 'pending_admin')
          return { recovered, result }
        },
        async (host, result) => {
          if (
            result.ok &&
            (result.value.status === 'connected' || result.value.status === 'pending_admin')
          ) {
            return ok({
              status: result.value.status,
              app: await refreshSavedLarkAppStatus(host, result.value.app.botId, result.value.app)
            })
          }
          return result
        }
      )
  }),
  defineMethod({
    name: 'bots.lark.cancelQr',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotLarkQrSession,
    handler: ({ sessionId }, ctx): Promise<ConnectorLarkResult<undefined>> =>
      withSetupHost(ctx, async () => {
        cancelLarkQrSession(sessionId)
        return ok(undefined)
      })
  }),
  defineMethod({
    name: 'bots.lark.connectManual',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotLarkConnectManual,
    handler: (params, ctx): Promise<ConnectorLarkResult<ConnectorLarkManualConnectResult>> =>
      runWithRecoverableLocalHost(
        larkAccessor(ctx),
        (host, recovering) =>
          connectManualLarkApp(
            host,
            ctx.runtime.bots.list(),
            (id, u) => ctx.runtime.bots.update(id, u),
            params,
            recovering
          ),
        (host, result) => finalizeRecoveredLarkManualConnect(host, params.botId, result)
      )
  }),
  defineMethod({
    name: 'bots.lark.completePairing',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotLarkAppId,
    handler: (
      { appId },
      ctx
    ): Promise<
      ConnectorLarkResult<{ paired: boolean; ownerOpenId?: string; app?: ConnectorLarkAppStatus }>
    > =>
      withHost<{ paired: boolean; ownerOpenId?: string; app?: ConnectorLarkAppStatus }>(
        ctx,
        async (host) => {
          const cred = await host.credentialStore.getApp(appId)
          if (!cred?.ownerOpenId) {
            return ok({ paired: false })
          }
          host.router.clearPairingCode(appId)
          const live = (await host.listAppStates(cred.botId)).find((entry) => entry.appId === appId)
          return ok({
            paired: true,
            ownerOpenId: cred.ownerOpenId,
            ...(live ? { app: toLarkAppStatus(live) } : {})
          })
        }
      )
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
          new LarkRestClient({
            appId: cred.appId,
            appSecret: cred.appSecret,
            region: cred.region,
            ...(host.domainOverride ? { baseUrl: host.domainOverride } : {})
          })
        const probe = await client.probeAccess()
        if (probe.status !== 'auth_error') {
          await host.updateAppMetadata(appId, {
            groupMsgStatus: probe.groupMsgStatus,
            ...(probe.botOpenId ? { botOpenId: probe.botOpenId } : {}),
            ...(probe.botName ? { botName: probe.botName } : {})
          })
          const savedEntry = ctx.runtime.bots
            .list()
            .find((b) => b.id === cred.botId)
            ?.larkApps?.find((entry) => entry.appId === appId)
          const nextBotName = probe.botName ?? cred.botName
          if (nextBotName && nextBotName !== savedEntry?.botName) {
            await ctx.runtime.bots
              .update(cred.botId, (saved) => ({
                larkApps: (saved.larkApps ?? []).map((entry) =>
                  entry.appId === appId ? { ...entry, botName: nextBotName } : entry
                )
              }))
              .catch(() => undefined)
          }
        }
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
        const cred = await host.credentialStore.getApp(appId)
        if (cred && cred.botId !== botId) {
          return fail('app_not_found')
        }
        host.router.clearPairingCode(appId)
        await host.disconnectApp(appId, { deleteCredentials: true })
        await ctx.runtime.bots
          .update(botId, (saved) => ({
            larkApps: (saved.larkApps ?? []).filter((entry) => entry.appId !== appId),
            members: saved.members.filter((m) => !(m.source === 'lark' && m.workspaceId === appId))
          }))
          .catch((error: unknown) => {
            if (!(error instanceof Error && error.message === 'bot_not_found')) {
              throw error
            }
          })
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
        return ok({
          json: JSON.stringify(
            buildLarkDiagnosticsBundle({
              region: app.region,
              appId: app.appId,
              wsState: app.wsState,
              wsHistory: app.wsHistory,
              apiErrors: app.apiErrors,
              groupMsgStatus: app.groupMsgStatus
            }),
            null,
            2
          )
        })
      })
  })
]

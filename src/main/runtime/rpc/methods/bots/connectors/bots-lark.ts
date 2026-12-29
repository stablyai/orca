import { BotLarkOwnerDm } from '#shared/rpc-contract/bots-lark-owner-dm-params'
// Host RPC methods for local Feishu/Lark setup, approval checks, people lookup, and disconnect.
import {
  LARK_APP_ID_PATTERN,
  type ConnectorLarkAppStatus,
  type ConnectorLarkCheckApprovalResult,
  type ConnectorLarkDiagnosticsResult,
  type ConnectorLarkHearsAppsResult,
  type ConnectorLarkManualConnectResult,
  type ConnectorLarkPeopleResult,
  type ConnectorLarkQrPollResult,
  type ConnectorLarkQrStartResult,
  type ConnectorLarkResult,
  type ConnectorLarkState,
  type LarkOwnerDmSettings
} from '../../../../../../shared/connector-bot-lark-contract'
import {
  BotLarkAppId,
  BotLarkConnectManual,
  BotLarkDisconnect,
  BotLarkPeople,
  BotLarkQrSession,
  BotLarkStartQr
} from '../../../../../../shared/rpc-contract/bots-connector-setup-params'
import { buildLarkDiagnosticsBundle } from '../../../../../lark/lark-diagnostics'
import { reportLarkConnectError } from '../../../../../lark/lark-probe-error'
import { LarkRestClient } from '../../../../../lark/lark-rest-client'
import { checkLarkHearsApps } from '../../../../../lark/lark-send-permission'
import { listLarkCandidatePeople } from '../../../../../lark/lark-people-directory'
import { botLarkApps } from '../../../../../../shared/bot-types'
import {
  cancelLarkQrSession,
  larkQrBotId,
  pollLarkQrSession,
  saveAndConnectLarkApp,
  startLarkQrSession,
  toLarkAppStatus
} from '../../../../../lark/lark-setup-service'
import { SHARE_SCOPED } from '#shared/bots/sharing/bot-share-rpc-methods'
import {
  holdToSharedAgent,
  endSignInWithAccess
} from '../../../../../bots/team-share/bot-share-chats'
import { viewedAnswer } from '../../../../../bots/team-share/bot-share-connector-views'
import { botShareScopedView } from '../../../../../bots/team-share/bot-share-scoped-view'
import { defineMethod } from '../../../core'
import { fail, larkAppsLinkedWith, larkRpc, ok } from './lark-rpc'
import type { AddedReplyField } from '#shared/rpc-contract/added-reply-field'
import { MEMBER_FILTERED } from '../../../callers/rpc-method-callers'

type ApprovalAdds<Field extends keyof ConnectorLarkCheckApprovalResult> = AddedReplyField<
  ConnectorLarkCheckApprovalResult,
  Field
>

export const BOT_LARK_METHODS = [
  defineMethod({
    name: 'bots.lark.ownerDm',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotLarkOwnerDm,
    handler: (params, ctx): Promise<ConnectorLarkResult<LarkOwnerDmSettings>> => {
      if (
        ctx.caller?.kind !== 'desktop' ||
        ctx.pairedDeviceId ||
        ctx.plugin ||
        (ctx.callerScope && ctx.callerScope.kind !== 'owner')
      ) {
        return Promise.resolve(fail('owner_dm_owner_only'))
      }
      return larkRpc.withHost(ctx, async (host) => {
        try {
          return ok(
            await host.ownerDmSettings(
              params.botId,
              params.appId,
              params.selection,
              params.confirmRecovery
            )
          )
        } catch (error) {
          return fail(error instanceof Error ? error.message : 'owner_dm_target_unavailable')
        }
      })
    }
  }),
  defineMethod({
    name: 'bots.lark.state',
    permission: 'accounts-admin',
    share: SHARE_SCOPED,
    callers: { phone: 'refused', teammate: MEMBER_FILTERED },
    params: null,
    handler: async (_params, ctx): Promise<ConnectorLarkResult<ConnectorLarkState>> =>
      viewedAnswer(
        await larkRpc.readState(
          ctx,
          async (host) => ({ apps: (await host.listAppStates()).map(toLarkAppStatus) }),
          { apps: [] }
        ),
        botShareScopedView(ctx)?.['bots.lark.state']
      )
  }),
  defineMethod({
    name: 'bots.lark.startQr',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: BotLarkStartQr,
    handler: ({ botId, region }, ctx): Promise<ConnectorLarkResult<ConnectorLarkQrStartResult>> =>
      larkRpc.withSetupHost(ctx, async (host, recovery) => {
        const bot = ctx.runtime.parts.bots.records.list().find((entry) => entry.id === botId)
        if (!bot) {
          return fail('bot_not_found')
        }
        const started = await startLarkQrSession(bot, region, host ?? recovery)
        if (started.ok) {
          endSignInWithAccess(ctx, () => cancelLarkQrSession(started.value.sessionId))
        }
        return started
      })
  }),
  defineMethod({
    name: 'bots.lark.pollQr',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: BotLarkQrSession,
    handler: async (
      { sessionId },
      ctx
    ): Promise<ConnectorLarkResult<ConnectorLarkQrPollResult>> => {
      holdToSharedAgent(ctx, larkQrBotId(sessionId))
      return larkRpc.withSetupHost(ctx, (host, recovery) =>
        pollLarkQrSession(
          host,
          (id, u) => ctx.runtime.parts.bots.records.update(id, u),
          sessionId,
          recovery
        )
      )
    }
  }),
  defineMethod({
    name: 'bots.lark.cancelQr',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: BotLarkQrSession,
    handler: async ({ sessionId }, ctx): Promise<ConnectorLarkResult<undefined>> => {
      holdToSharedAgent(ctx, larkQrBotId(sessionId))
      return larkRpc.withSetupHost(ctx, async () => {
        cancelLarkQrSession(sessionId)
        return ok(undefined)
      })
    }
  }),
  defineMethod({
    name: 'bots.lark.connectManual',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: BotLarkConnectManual,
    handler: (params, ctx): Promise<ConnectorLarkResult<ConnectorLarkManualConnectResult>> =>
      larkRpc.withSetupHost(ctx, async (host, recovery) => {
        // Checked before the secret is saved: a failed record update would orphan it, and saving
        // an App ID another agent holds would silently re-point it.
        const bots = ctx.runtime.parts.bots.records.list()
        const targetBot = bots.find((bot) => bot.id === params.botId)
        if (!targetBot) {
          return fail('bot_not_found')
        }
        let existingApp: ReturnType<typeof botLarkApps>[number] | undefined
        if (params.replaceAppId) {
          if (params.replaceAppId !== params.appId) {
            return fail('app_id_mismatch')
          }
          existingApp = botLarkApps(targetBot).find((app) => app.appId === params.replaceAppId)
          if (!existingApp) {
            return fail('app_not_found')
          }
          if (existingApp.region !== params.region) {
            return fail('region_mismatch')
          }
        }
        if (
          bots.some(
            (bot) =>
              bot.id !== params.botId && botLarkApps(bot).some((app) => app.appId === params.appId)
          )
        ) {
          return fail('app_already_linked')
        }
        // The SDK's socket never starts for any other shape, with no error to show.
        if (!LARK_APP_ID_PATTERN.test(params.appId)) {
          return ok({ status: 'auth_error', error: 'invalid_credentials' })
        }
        // Stops it before the secret is saved, as a cancelled scan: past that, linking has to finish.
        const ended = new AbortController()
        endSignInWithAccess(ctx, () => ended.abort(new Error('denied')))
        try {
          const res = await saveAndConnectLarkApp(
            host,
            (id, u) => ctx.runtime.parts.bots.records.update(id, u),
            {
              ...params,
              ...(!host && existingApp
                ? {
                    ownerOpenId: existingApp.ownerOpenId,
                    ownerName: existingApp.ownerName,
                    tenantName: existingApp.tenantName
                  }
                : {})
            },
            recovery,
            ended.signal
          )
          if (res.status === 'auth_error') {
            return ok(res)
          }
          return res.status === 'pairing_needed' && res.pairingCode
            ? ok({ status: 'pairing_needed', app: res.app, pairingCode: res.pairingCode })
            : ok({
                status: res.status === 'pairing_needed' ? 'connected' : res.status,
                app: res.app
              })
        } catch (error) {
          return reportLarkConnectError(params.region, error, params.appSecret)
        }
      })
  }),
  defineMethod({
    name: 'bots.lark.completePairing',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: BotLarkAppId,
    handler: (
      { appId },
      ctx
    ): Promise<
      ConnectorLarkResult<{ paired: boolean; ownerOpenId?: string; app?: ConnectorLarkAppStatus }>
    > =>
      larkRpc.withHost<{ paired: boolean; ownerOpenId?: string; app?: ConnectorLarkAppStatus }>(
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
            ...(live
              ? ({ app: toLarkAppStatus(live) } satisfies AddedReplyField<
                  { app?: ConnectorLarkAppStatus },
                  'app'
                >)
              : {})
          })
        }
      )
  }),
  defineMethod({
    name: 'bots.lark.checkApproval',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: BotLarkAppId,
    handler: ({ appId }, ctx): Promise<ConnectorLarkResult<ConnectorLarkCheckApprovalResult>> =>
      larkRpc.withHost(ctx, async (host) => {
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
        const flags = {
          ...(probe.appEnabled !== undefined
            ? ({ appEnabled: probe.appEnabled } satisfies ApprovalAdds<'appEnabled'>)
            : {}),
          ...(probe.canSendReplies !== undefined
            ? ({ canSendReplies: probe.canSendReplies } satisfies ApprovalAdds<'canSendReplies'>)
            : {})
        }
        if (probe.status !== 'auth_error') {
          await host.updateAppMetadata(appId, {
            groupMsgStatus: probe.groupMsgStatus,
            ...flags,
            ...(probe.botOpenId ? { botOpenId: probe.botOpenId } : {}),
            ...(probe.botName ? { botName: probe.botName } : {})
          })
          const savedEntry = ctx.runtime.parts.bots.records
            .list()
            .find((b) => b.id === cred.botId)
            ?.larkApps?.find((entry) => entry.appId === appId)
          const nextBotName = probe.botName ?? cred.botName
          if (nextBotName && nextBotName !== savedEntry?.botName) {
            await ctx.runtime.parts.bots.records
              .update(cred.botId, (saved) => ({
                larkApps: (saved.larkApps ?? []).map((entry) =>
                  entry.appId === appId ? { ...entry, botName: nextBotName } : entry
                )
              }))
              .catch(() => undefined)
          }
        }
        return ok({ status: probe.status, groupMsgStatus: probe.groupMsgStatus, ...flags })
      })
  }),
  defineMethod({
    name: 'bots.lark.people',
    permission: 'accounts-admin',
    share: 'not-shared',
    // Gated on bots.chat-app-people.v1; older hosts refuse it here.
    callers: { phone: 'execution-host', teammate: 'accountWide' },
    params: BotLarkPeople,
    handler: ({ appId, query }, ctx): Promise<ConnectorLarkResult<ConnectorLarkPeopleResult>> =>
      larkRpc.withHost(ctx, async (host) =>
        ok(await listLarkCandidatePeople(host, appId, larkAppsLinkedWith(ctx, appId), query))
      )
  }),
  defineMethod({
    name: 'bots.lark.hearsApps',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: BotLarkAppId,
    handler: ({ appId }, ctx): Promise<ConnectorLarkResult<ConnectorLarkHearsAppsResult>> =>
      larkRpc.withHost(ctx, async (host) => {
        const client = host.getRestClient(appId)
        return ok({ hearsApps: client ? await checkLarkHearsApps(client) : undefined })
      })
  }),
  defineMethod({
    name: 'bots.lark.disconnect',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: BotLarkDisconnect,
    handler: ({ botId, appId }, ctx): Promise<ConnectorLarkResult<undefined>> =>
      larkRpc.withHost(ctx, async (host) => {
        const cred = await host.credentialStore.getApp(appId)
        if (cred && cred.botId !== botId) {
          return fail('app_not_found')
        }
        host.router.clearPairingCode(appId)
        await host.disconnectApp(appId, { deleteCredentials: true })
        await ctx.runtime.parts.bots.records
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
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: BotLarkAppId,
    handler: ({ appId }, ctx): Promise<ConnectorLarkResult<ConnectorLarkDiagnosticsResult>> =>
      larkRpc.withHost(ctx, async (host) => {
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

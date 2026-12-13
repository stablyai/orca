// Manual Feishu/Lark Custom App connection & validation for the bots.lark.connectManual RPC.
import { botLarkApps, type Bot } from '../../shared/bot-types'
import {
  LARK_APP_ID_PATTERN,
  type ConnectorLarkAppStatus,
  type ConnectorLarkManualConnectResult,
  type ConnectorLarkResult,
  type LarkRegion
} from '../../shared/connector-bot-lark-contract'
import type { LarkHostService } from './lark-host-service'
import { saveAndConnectLarkApp, toLarkAppStatus } from './lark-setup-service'

export type ConnectManualLarkParams = {
  botId: string
  region: LarkRegion
  appId: string
  appSecret: string
  replaceAppId?: string
}

export async function refreshSavedLarkAppStatus(
  host: LarkHostService,
  botId: string,
  app: ConnectorLarkAppStatus
): Promise<ConnectorLarkAppStatus> {
  const live = (await host.listAppStates(botId)).find((entry) => entry.appId === app.appId)
  return live ? toLarkAppStatus(live) : app
}

export async function connectManualLarkApp(
  host: LarkHostService,
  bots: readonly Bot[],
  updateBot: (
    botId: string,
    updater: (saved: Bot) => { larkApps: NonNullable<Bot['larkApps']> }
  ) => Promise<unknown>,
  params: ConnectManualLarkParams,
  recovering: boolean
): Promise<{
  recovered: boolean
  result: ConnectorLarkResult<ConnectorLarkManualConnectResult>
}> {
  // Checked before the secret is saved: a failed record update would orphan it, and saving
  // an App ID another agent holds would silently re-point it.
  const targetBot = bots.find((bot) => bot.id === params.botId)
  if (!targetBot) {
    return { recovered: false, result: { ok: false, error: 'bot_not_found' } }
  }
  let existingApp: ReturnType<typeof botLarkApps>[number] | undefined
  if (params.replaceAppId) {
    if (params.replaceAppId !== params.appId) {
      return { recovered: false, result: { ok: false, error: 'app_id_mismatch' } }
    }
    existingApp = botLarkApps(targetBot).find((app) => app.appId === params.replaceAppId)
    if (!existingApp) {
      return { recovered: false, result: { ok: false, error: 'app_not_found' } }
    }
    if (existingApp.region !== params.region) {
      return { recovered: false, result: { ok: false, error: 'region_mismatch' } }
    }
  }
  if (
    bots.some(
      (bot) => bot.id !== params.botId && botLarkApps(bot).some((app) => app.appId === params.appId)
    )
  ) {
    return { recovered: false, result: { ok: false, error: 'app_already_linked' } }
  }
  // The SDK's socket never starts for any other shape, with no error to show.
  if (!LARK_APP_ID_PATTERN.test(params.appId)) {
    return {
      recovered: false,
      result: { ok: true, value: { status: 'auth_error', error: 'invalid_credentials' } }
    }
  }
  try {
    const res = await saveAndConnectLarkApp(
      host,
      updateBot,
      {
        ...params,
        ...(recovering && existingApp
          ? {
              ownerOpenId: existingApp.ownerOpenId,
              ownerName: existingApp.ownerName,
              tenantName: existingApp.tenantName
            }
          : {})
      },
      recovering ? { replaceUnreadable: true, deferConnect: true } : undefined
    )
    if (res.status === 'auth_error') {
      return { recovered: false, result: { ok: true, value: res } }
    }
    const result: ConnectorLarkResult<ConnectorLarkManualConnectResult> =
      res.status === 'pairing_needed' && res.pairingCode
        ? {
            ok: true,
            value: { status: 'pairing_needed', app: res.app, pairingCode: res.pairingCode }
          }
        : {
            ok: true,
            value: {
              status: res.status === 'pending_admin' ? 'pending_admin' : 'connected',
              app: res.app
            }
          }
    return { recovered: recovering, result }
  } catch (error) {
    return {
      recovered: false,
      result: { ok: false, error: error instanceof Error ? error.message : 'connect_failed' }
    }
  }
}

export async function finalizeRecoveredLarkManualConnect(
  host: LarkHostService,
  botId: string,
  result: ConnectorLarkResult<ConnectorLarkManualConnectResult>
): Promise<ConnectorLarkResult<ConnectorLarkManualConnectResult>> {
  if (!result.ok || result.value.status === 'auth_error') {
    return result
  }
  const app = await refreshSavedLarkAppStatus(host, botId, result.value.app)
  if (!app.ownerOpenId) {
    const pairingCode = host.router.ensurePairingCode(app.appId)
    if (pairingCode) {
      return {
        ok: true,
        value: { status: 'pairing_needed', app: { ...app, pairingCode }, pairingCode }
      }
    }
  }
  return {
    ok: true,
    value: {
      status: result.value.status === 'pending_admin' ? 'pending_admin' : 'connected',
      app
    }
  }
}

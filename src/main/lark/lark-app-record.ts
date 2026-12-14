// The bot record's row for a Feishu/Lark app just saved, replacing that app's earlier row.
import type { Bot } from '../../shared/bot-types'
import type { LarkAppCredential } from './lark-credential-store'

export function larkAppRecordUpdate(
  saved: LarkAppCredential
): (existing: Bot) => { larkApps: NonNullable<Bot['larkApps']> } {
  return (existing) => ({
    larkApps: [
      ...(existing.larkApps ?? []).filter((entry) => entry.appId !== saved.appId),
      {
        appId: saved.appId,
        region: saved.region,
        ...(saved.botName ? { botName: saved.botName } : {}),
        ...(saved.tenantName ? { tenantName: saved.tenantName } : {}),
        ...(saved.ownerOpenId ? { ownerOpenId: saved.ownerOpenId } : {}),
        ...(saved.ownerName ? { ownerName: saved.ownerName } : {})
      }
    ]
  })
}

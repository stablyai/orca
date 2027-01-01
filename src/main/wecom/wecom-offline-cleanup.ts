import { dirname, join } from 'node:path'
import { wecomReplyAccount } from '#shared/connectors/wecom-addressing'
import { discardLocalReplies } from '../local-connectors/disconnect-replies'
import { defaultWeComCredentialStorePath, WeComCredentialStore } from './wecom-credential-store'
import { WeComStateStore } from './wecom-state-store'

/**
 * Removes persisted WeCom credentials, reply progress and owed outbox rows for a deleted Orca bot
 * without starting the connector (used when the WeCom host is not running or is switched off).
 */
export async function forgetWeComBotOffline(
  botId: string,
  credentialFilePath: string = defaultWeComCredentialStorePath()
): Promise<void> {
  const store = new WeComCredentialStore(credentialFilePath)
  let wids: string[]
  try {
    wids = await store.deleteBotsForBot(botId)
  } catch {
    return
  }
  if (wids.length === 0) {
    return
  }
  const stateStore = new WeComStateStore(join(dirname(credentialFilePath), 'state.json'))
  for (const botWid of wids) {
    await stateStore.purgeBot(botWid).catch(() => undefined)
    await discardLocalReplies(undefined, wecomReplyAccount(botWid))
  }
}

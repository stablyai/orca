// Clears a deleted bot's saved WeCom data without starting the (possibly disabled) connector host.
import { dirname, join } from 'node:path'
import { WeComCredentialStore } from './wecom-credential-store'
import { WeComStateStore } from './wecom-state-store'

export async function forgetSavedWecomBot(
  credentialFilePath: string,
  botId: string
): Promise<string[]> {
  const removed = await new WeComCredentialStore(credentialFilePath).deleteBotsForBot(botId)
  if (removed.length === 0) {
    return removed
  }
  const state = new WeComStateStore(join(dirname(credentialFilePath), 'state.json'))
  await state.load()
  for (const wecomBotId of removed) {
    state.purgeBot(wecomBotId)
  }
  await state.close()
  return removed
}

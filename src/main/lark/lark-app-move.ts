// A Feishu/Lark app's sign-in and what is known of its chats, on the way to the computer its bot moved to.
import { z } from 'zod'
import { botLarkApps, type Bot } from '#shared/bot-types'
import { BotLarkLinkSchema } from '#shared/bots/core/bot-record-schemas'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { LarkAppCredentialSchema, LarkCredentialStore } from './lark-credential-store'
import type { InstalledLarkHost } from './lark-host-install'
import type { LarkHostService } from './lark-host-service'

/** `state`: what it has read, and its conversations there. */
export const LarkAppOnMove = lazyZodSchema(() =>
  z.object({
    credential: LarkAppCredentialSchema,
    link: BotLarkLinkSchema,
    state: z.string().optional()
  })
)
export type LarkAppOnMove = z.infer<typeof LarkAppOnMove>

export async function larkAppsToMove(
  host: LarkHostService,
  bot: Bot,
  isBrief: boolean
): Promise<LarkAppOnMove[]> {
  // Its socket is closed for certain before the new computer opens one: Lark gives a message to either.
  host.leaveBot(bot.id)
  const credentials = await host.credentialStore.getAppsForBot(bot.id)
  return credentials.flatMap((credential) => {
    const { appId } = credential
    const link = botLarkApps(bot).find((app) => app.appId === appId)
    return link ? [{ credential, link, state: host.stateStore.copyApp(appId, isBrief) }] : []
  })
}

/** One that the bot, or another one, is connected to here already stays as it is. Any other copy here is an
 *  older one of this bot. Returns those that the bot has here now. */
export async function keepLarkApps(
  host: LarkHostService,
  updateBot: (botId: string, edit: (saved: Bot) => Partial<Bot>) => Promise<unknown>,
  bot: Bot,
  sent: readonly LarkAppOnMove[]
): Promise<string[]> {
  const kept: string[] = []
  for (const { credential, link, state } of sent) {
    const { appId, botId } = credential
    const here = await host.credentialStore.getApp(appId)
    if (here && here.botId !== botId) {
      continue
    }
    if (!here || !botLarkApps(bot).some((app) => app.appId === appId)) {
      if (state) {
        await host.stateStore.restoreApp(state)
      }
      const saved = await host.credentialStore.saveApp(credential)
      await updateBot(botId, (now) => ({
        larkApps: [...botLarkApps(now).filter((app) => app.appId !== appId), link]
      }))
      await host.connectAppWithRetry(saved)
    }
    kept.push(appId)
  }
  return kept
}

/** Also while Lark is off: what the new computer has must not come back here. */
export async function forgetMovedLarkApps(
  lifecycle: Pick<InstalledLarkHost, 'startIfConfigured' | 'credentialFilePath'>,
  botId: string,
  kept: readonly string[]
): Promise<void> {
  const host = await lifecycle.startIfConfigured()
  const store = host?.credentialStore ?? new LarkCredentialStore(lifecycle.credentialFilePath())
  for (const { appId } of await store.getAppsForBot(botId)) {
    if (kept.includes(appId)) {
      await (host?.disconnectApp(appId, { deleteCredentials: true }) ?? store.deleteApp(appId))
    }
  }
}

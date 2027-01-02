// A Feishu/Lark app's sign-in and what is known of its chats, on the way to the computer its bot moved to.
import { z } from 'zod'
import { botLarkApps, type Bot } from '#shared/bot-types'
import { BotLarkLinkSchema } from '#shared/bots/core/bot-record-schemas'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { LarkAppCredentialSchema } from './lark-credential-store'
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

export async function larkAppsToMove(host: LarkHostService, bot: Bot): Promise<LarkAppOnMove[]> {
  const credentials = await host.credentialStore.getAppsForBot(bot.id)
  return credentials.flatMap((credential) => {
    const { appId } = credential
    const link = botLarkApps(bot).find((app) => app.appId === appId)
    return link ? [{ credential, link, state: host.stateStore.copyApp(appId) }] : []
  })
}

/** One that is connected here already stays as it is. */
export async function keepLarkApps(
  host: LarkHostService,
  updateBot: (botId: string, edit: (saved: Bot) => Partial<Bot>) => Promise<unknown>,
  sent: readonly LarkAppOnMove[]
): Promise<void> {
  for (const { credential, link, state } of sent) {
    const { appId, botId } = credential
    const here = await host.credentialStore.getApp(appId)
    if (here && here.botId !== botId) {
      continue
    }
    if (!here && state) {
      await host.stateStore.restoreApp(state)
    }
    const saved = here ?? (await host.credentialStore.saveApp(credential))
    await updateBot(botId, (bot) => {
      const apps = botLarkApps(bot)
      return apps.some((app) => app.appId === appId) ? {} : { larkApps: [...apps, link] }
    })
    if (!host.getRestClient(appId)) {
      await host.connectAppWithRetry(saved)
    }
  }
}

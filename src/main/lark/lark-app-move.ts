// A Feishu/Lark app's sign-in and what is known of its chats, on the way to the computer its bot moved to.
import { z } from 'zod'
import { botLarkApps, type Bot } from '#shared/bot-types'
import { BotLarkLinkSchema } from '#shared/bots/core/bot-record-schemas'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import {
  LarkAppCredentialSchema,
  LarkCredentialStore,
  type LarkAppCredential
} from './lark-credential-store'
import { CredentialDecryptionError } from '../credentials/integration-credential-file'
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
  const added: { saved: LarkAppCredential; link: LarkAppOnMove['link'] }[] = []
  for (const { credential, link, state } of sent) {
    const { appId, botId } = credential
    const here = await host.credentialStore.getApp(appId).catch((error: unknown) => {
      if (error instanceof CredentialDecryptionError) {
        return null
      }
      throw error
    })
    if (here?.botId !== botId || !botLarkApps(bot).some((app) => app.appId === appId)) {
      // First, as another bot may connect to it meanwhile.
      const saved = host.isRunByAnother(appId, botId)
        ? null
        : await host.credentialStore.saveAppUnlessTaken(credential)
      if (!saved) {
        continue
      }
      await (state && host.stateStore.restoreApp(state))
      added.push({ saved, link })
    }
    kept.push(appId)
  }
  if (added.length > 0) {
    // In one write: with only some of them, the people of the others would lose the bot.
    const isOld = ({ appId }: { appId: string }) => !added.some(({ link }) => link.appId === appId)
    await updateBot(bot.id, (now) => ({
      larkApps: [...botLarkApps(now).filter(isOld), ...added.map(({ link }) => link)]
    }))
  }
  for (const { saved } of added) {
    await host.connectAppWithRetry(saved)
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

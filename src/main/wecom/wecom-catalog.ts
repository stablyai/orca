import { removalStaged, finishUnreadableRemoval } from './wecom-deletion-marker'
import { changeConnection } from '../bots/bot-connector-mutations'
import type { WeComBotCredential, WeComCredentialStore } from './wecom-credential-store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { WeComHostServiceDeps } from './wecom-host-service-types'

export async function removeWeComCard(
  runtime: OrcaRuntimeService,
  botId: string,
  wecomBotId: string
): Promise<void> {
  if (!runtime.bots.list().some((bot) => bot.id === botId)) {
    return
  }
  await runtime.bots.update(
    botId,
    (bot) => ({
      members: bot.members.filter((m) => m.source !== 'wecom' || m.workspaceId !== wecomBotId),
      wecomBots: (bot.wecomBots ?? []).filter((entry) => entry.wecomBotId !== wecomBotId)
    }),
    { durable: true }
  )
}

export function weComCatalog(
  runtime: OrcaRuntimeService
): NonNullable<WeComHostServiceDeps['reconcileBinding']> {
  return async ({ botId, wecomBotId, ownerWecomUserId, botName }) => {
    const bots = runtime.bots.list()
    const target = bots.find((bot) => bot.id === botId)
    if (
      !target ||
      bots.some(
        (bot) => bot.id !== botId && bot.wecomBots?.some((entry) => entry.wecomBotId === wecomBotId)
      )
    ) {
      throw new Error('wecom_binding_changed')
    }
    const existing = target.wecomBots?.find((entry) => entry.wecomBotId === wecomBotId)
    if (existing && existing.ownerWecomUserId === ownerWecomUserId) {
      return
    }
    await runtime.bots.update(botId, (saved) => ({
      wecomBots: [
        ...(saved.wecomBots ?? []).filter((entry) => entry.wecomBotId !== wecomBotId),
        { ...existing, wecomBotId, botName: existing?.botName ?? botName, ownerWecomUserId }
      ],
      ...(!ownerWecomUserId
        ? {
            members: saved.members.filter(
              (m) => m.source !== 'wecom' || m.workspaceId !== wecomBotId
            )
          }
        : {})
    }))
  }
}

export async function reconcileWeComBinding(
  deps: WeComHostServiceDeps,
  credential: WeComBotCredential
): Promise<boolean> {
  const { botId, wecomBotId, ownerWecomUserId, botName } = credential
  if (!deps.getBots().some((bot) => bot.id === botId)) {
    return false
  }
  try {
    await deps.reconcileBinding?.({ botId, wecomBotId, ownerWecomUserId, botName })
    return true
  } catch {
    console.warn('[wecom] could not restore one binding; reconnect to retry')
    return false
  }
}

export async function recoverWeComBindings(
  deps: WeComHostServiceDeps,
  store: WeComCredentialStore,
  active: () => boolean,
  connect: (credential: WeComBotCredential) => void
): Promise<void> {
  if (deps.removeBinding) {
    for (const [id, owner] of Object.entries(await store.pendingUnlinks())) {
      if (!active()) {
        return
      }
      await changeConnection(owner, id, async () => {
        if (!active() || (await store.pendingUnlinks())[id] !== owner) {
          return
        }
        try {
          await deps.removeBinding?.(owner, id)
          await store.finishUnlink(owner, id)
        } catch {
          console.warn('[wecom] could not finish pending disconnect')
        }
      })
    }
  }
  for (const { botId, wecomBotId } of await store.listBots()) {
    if (!active()) {
      return
    }
    await changeConnection(botId, wecomBotId, async () => {
      // Another binding's repair may have yielded to unlink. Re-read before writing the catalog.
      const entry = await store.getBot(wecomBotId)
      if (!entry || entry.botId !== botId || !active()) {
        return
      }
      if (!deps.getBots().some((bot) => bot.id === entry.botId)) {
        try {
          const staged = await removalStaged(store.path, botId)
          if (staged || entry.pendingRemoval) {
            await store.deleteBotsForBot(botId)
            if (staged) {
              await finishUnreadableRemoval(store.path, botId)
            }
          }
        } catch {
          console.warn('[wecom] could not finish pending removal')
        }
        return
      }
      if ((await reconcileWeComBinding(deps, entry)) && active()) {
        connect(entry)
      }
    })
  }
}

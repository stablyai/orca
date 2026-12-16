import type { WeComBotCredential, WeComCredentialStore } from './wecom-credential-store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { WeComHostServiceDeps } from './wecom-host-service-types'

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

export async function* recoverWeComBindings(
  deps: WeComHostServiceDeps,
  store: WeComCredentialStore
): AsyncGenerator<WeComBotCredential> {
  for (const entry of await store.listBots()) {
    if (entry.pendingRemoval && !deps.getBots().some((bot) => bot.id === entry.botId)) {
      try {
        await store.deleteBot(entry.wecomBotId, entry.installationId)
      } catch {
        console.warn('[wecom] could not finish pending removal')
      }
      continue
    }
    if (await reconcileWeComBinding(deps, entry)) {
      // A disabled host can be unlinked while startup is repairing its catalog.
      const current = await store.getBot(entry.wecomBotId)
      if (current?.botId === entry.botId && current.installationId === entry.installationId) {
        yield current
      }
    }
  }
}

import { botWeComBots } from '#shared/bot-types'
import type { WeComBotCredential, WeComCredentialStore } from './wecom-credential-store'
import type { WeComHostDeps } from './wecom-host-api'
import { wecomReplaceFinalizeEdit } from './wecom-link-record'

export type WeComReplacementContext = {
  pendingReplacements: Map<string, string>
  credentialsCache: Map<string, WeComBotCredential>
  replacementTimers: Map<string, ReturnType<typeof setTimeout>>
  lifecycleGeneration?: number
  isStopped?: boolean
  runReplacement?(botId: string, botWid: string): Promise<void>
  credentialStore: WeComCredentialStore
  deps: Pick<WeComHostDeps, 'updateBot' | 'getBots' | 'onStateChanged'>
  detachBot(botWid: string): Promise<void>
}

/** Finish a deferred replaceBotWid swap only when the bot record update actually applied. */
export async function finalizeWeComReplacement(
  ctx: WeComReplacementContext,
  botId: string,
  botWid: string,
  generation?: number
): Promise<void> {
  const oldBotWid = ctx.pendingReplacements.get(botWid)
  if (!oldBotWid || oldBotWid === botWid) {
    return
  }
  const cred = ctx.credentialsCache.get(botWid)
  if (!cred?.ownerUserId) {
    return
  }
  const ownerLink = {
    wecomBotId: botWid,
    ...(cred.botName ? { botName: cred.botName } : {}),
    ownerWeComUserId: cred.ownerUserId,
    ...(cred.ownerName ? { ownerName: cred.ownerName } : {})
  }
  // Never detach the old installation when updateBot rejects or skips the swap: the unchanged
  // record and member grants still reference the old BotID, and the owner credential is already set.
  let committed = false
  try {
    await ctx.deps.updateBot(botId, (saved) => {
      if (!botWeComBots(saved).some((b) => b.wecomBotId === oldBotWid)) {
        return {}
      }
      return wecomReplaceFinalizeEdit(saved, oldBotWid, ownerLink)
    })
    // Only trust persisted state after updateBot resolved without rejecting.
    const after = ctx.deps.getBots().find((b) => b.id === botId)
    committed = Boolean(
      after &&
      botWeComBots(after).some((b) => b.wecomBotId === botWid) &&
      !botWeComBots(after).some((b) => b.wecomBotId === oldBotWid)
    )
  } catch (error) {
    console.warn('[wecom] could not finalize botWid replacement', error)
  }
  if (!committed) {
    return
  }
  const cleared = await ctx.credentialStore
    .updateBot(botWid, { replaceBotWid: undefined })
    .catch(() => null)
  if (!cleared) {
    // Keep the marker and pending entry: retry instead of leaving a stale persisted marker.
    scheduleWeComReplacementRetry(ctx, botId, botWid, generation)
    return
  }
  ctx.credentialsCache.set(botWid, cleared)
  // Detach only while the old BotID still belongs to this bot; never detach another bot's install.
  // Keep pendingReplacements until cleanup finishes so a failed read/detach retries and survives restart.
  try {
    const oldCred = await ctx.credentialStore.getBot(oldBotWid)
    if (!oldCred || oldCred.botId === botId) {
      await ctx.detachBot(oldBotWid)
    }
  } catch (error) {
    console.warn('[wecom] could not clean up replaced bot credential', error)
    scheduleWeComReplacementRetry(ctx, botId, botWid, generation)
    return
  }
  ctx.pendingReplacements.delete(botWid)
  clearTimeout(ctx.replacementTimers.get(botWid))
  ctx.replacementTimers.delete(botWid)
}

export function scheduleWeComReplacementRetry(
  ctx: WeComReplacementContext,
  botId: string,
  botWid: string,
  generation?: number
): void {
  const stale = (): boolean =>
    Boolean(ctx.isStopped) ||
    (generation !== undefined &&
      ctx.lifecycleGeneration !== undefined &&
      generation !== ctx.lifecycleGeneration)
  if (stale() || ctx.replacementTimers.has(botWid)) {
    return
  }
  ctx.replacementTimers.set(
    botWid,
    setTimeout(() => {
      ctx.replacementTimers.delete(botWid)
      if (stale()) {
        return
      }
      void (ctx.runReplacement?.(botId, botWid) ?? finalizeWeComReplacement(ctx, botId, botWid))
    }, 5_000)
  )
}

// Delete-time suspension for Windows Antigravity own-skills sync so bot home removal never races.
import { realpath } from 'node:fs/promises'
import { resolve } from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'

const pendingLookups = new Set<{ home: string; platform: NodeJS.Platform; removed: boolean }>()
const suspendedBotSyncs = new Map<string, number>()
const suspendedHomeSyncs = new Map<string, number>()
const suspendListeners = new Set<
  (botId: string, homeKeys: readonly string[]) => Promise<void> | void
>()

export function normalizeBotHomeSuspendKey(
  home: string,
  platform: NodeJS.Platform = process.platform
): string {
  const normalized = resolve(home).replace(/[\\/]+$/, '')
  return platform === 'win32' ? normalized.toLowerCase() : normalized
}

export function isBotOwnSkillsSyncSuspended(botId: string): boolean {
  return (suspendedBotSyncs.get(botId) ?? 0) > 0
}

export function isBotHomeOwnSkillsSyncSuspended(
  home: string,
  platform: NodeJS.Platform = process.platform
): boolean {
  if (suspendedHomeSyncs.size === 0) {
    return false
  }
  const exact = normalizeBotHomeSuspendKey(home, platform)
  if ((suspendedHomeSyncs.get(exact) ?? 0) > 0) {
    return true
  }
  if (platform !== process.platform) {
    const hostKey = normalizeBotHomeSuspendKey(home, process.platform)
    return (suspendedHomeSyncs.get(hostKey) ?? 0) > 0
  }
  return false
}

// A lookup can outlive a successful removal without ever reaching the link queue.
export async function resolveBotHomeForSkills(
  home: string,
  platform: NodeJS.Platform
): Promise<string | undefined> {
  if (isBotHomeOwnSkillsSyncSuspended(home, platform)) {
    return
  }
  const lookup = { home, platform, removed: false }
  pendingLookups.add(lookup)
  const cancelled = () => lookup.removed || isBotHomeOwnSkillsSyncSuspended(home, platform)
  try {
    const path = await realpath(home)
    return cancelled() || isBotHomeOwnSkillsSyncSuspended(path, platform) ? undefined : path
  } catch (error) {
    if (cancelled() && isDefinitiveAbsence(error)) {
      return
    }
    throw error
  } finally {
    pendingLookups.delete(lookup)
  }
}

export function registerBotOwnSkillsSuspendListener(
  listener: (botId: string, homeKeys: readonly string[]) => Promise<void> | void
): () => void {
  suspendListeners.add(listener)
  return () => {
    suspendListeners.delete(listener)
  }
}

/** Closes any own-skills watcher and drains ALL in-flight link/copy passes for `botId`/`home`
 *  before destructive bot-home removal so `rm` never races or recreates a deleted bot home. */
export async function suspendBotOwnSkillsSync<T>(
  botId: string,
  home: string,
  work: () => Promise<T>
): Promise<T> {
  const realHome = await realpath(home).catch(() => null)
  const homes = realHome ? [home, realHome] : [home]
  const homeKeys = [
    ...new Set(
      homes.flatMap((p) => [
        normalizeBotHomeSuspendKey(p, process.platform),
        normalizeBotHomeSuspendKey(p, 'win32')
      ])
    )
  ]
  suspendedBotSyncs.set(botId, (suspendedBotSyncs.get(botId) ?? 0) + 1)
  for (const key of homeKeys) {
    suspendedHomeSyncs.set(key, (suspendedHomeSyncs.get(key) ?? 0) + 1)
  }
  try {
    await Promise.allSettled(
      [...suspendListeners].map((listener) =>
        Promise.resolve().then(() => listener(botId, homeKeys))
      )
    )
    const result = await work()
    for (const lookup of pendingLookups) {
      const key = normalizeBotHomeSuspendKey(lookup.home, lookup.platform)
      if (homes.some((path) => normalizeBotHomeSuspendKey(path, lookup.platform) === key)) {
        lookup.removed = true
      }
    }
    return result
  } finally {
    const remainingBot = (suspendedBotSyncs.get(botId) ?? 1) - 1
    if (remainingBot <= 0) {
      suspendedBotSyncs.delete(botId)
    } else {
      suspendedBotSyncs.set(botId, remainingBot)
    }
    for (const key of homeKeys) {
      const remainingHome = (suspendedHomeSyncs.get(key) ?? 1) - 1
      if (remainingHome <= 0) {
        suspendedHomeSyncs.delete(key)
      } else {
        suspendedHomeSyncs.set(key, remainingHome)
      }
    }
  }
}

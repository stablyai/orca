import type { Bot, BotAgent } from '#shared/bot-types'
import { botLaunchFromChoices, BotLaunchSchema } from '#shared/bots/chats/bot-launch'
import {
  botModelRelayChain,
  type BotModelRelay,
  type RelaySlot
} from '#shared/bots/bot-model-relay'
import {
  botHasModelRelayChain,
  botModelRelayMatchedSlot,
  botModelRelayOverrideMatchedSlot,
  sameRelayOverride
} from '#shared/bots/bot-model-relay-match'
import {
  clearRelayCooldown,
  pushRelayHistory,
  type BotModelRelayRuntimeState,
  type ModelRelayOverride
} from '#shared/bots/bot-model-relay-state'

export type ObservedRelayRunResult =
  | { kind: 'unmanaged' }
  | { kind: 'matched'; slot: RelaySlot; nextState: BotModelRelayRuntimeState | null }
  | { kind: 'override'; nextState: BotModelRelayRuntimeState | null }

function applyMatchedSlot(
  bot: Bot,
  current: BotModelRelayRuntimeState,
  slot: RelaySlot,
  sessionId: string | undefined,
  now: number,
  recordHistory: boolean
): BotModelRelayRuntimeState | null {
  const alreadyClean =
    current.activeSlot === slot &&
    current.override === undefined &&
    current.halted === undefined &&
    (slot > 1 || (current.switchback === undefined && current.manual === undefined))
  if (alreadyClean) {
    return null
  }
  let next: BotModelRelayRuntimeState = {
    ...clearRelayCooldown(current, slot),
    activeSlot: slot,
    since: current.activeSlot === slot ? current.since : now,
    revision: current.revision + 1,
    halted: undefined,
    override: undefined
  }
  if (slot === 1) {
    next = { ...next, switchback: undefined, manual: undefined }
  } else {
    next = { ...next, manual: { slot, at: now } }
    if (bot.modelRelay?.enabled) {
      const prevSwitchback =
        current.switchback?.sourceSlot === slot ? current.switchback : undefined
      next = {
        ...next,
        switchback: {
          targetSlot: 1,
          sourceSlot: slot === 2 ? 2 : 3,
          armedAt: prevSwitchback?.armedAt ?? now,
          sessions: prevSwitchback?.sessions ?? (sessionId ? [sessionId] : []),
          ...(prevSwitchback?.completedAt !== undefined
            ? { completedAt: prevSwitchback.completedAt }
            : {})
        }
      }
    } else {
      next = { ...next, switchback: undefined }
    }
  }
  if (recordHistory && current.activeSlot !== slot) {
    next = pushRelayHistory(next, {
      at: now,
      from: current.activeSlot,
      to: slot,
      reason: 'manual',
      actor: 'user',
      ...(sessionId ? { sessionId } : {})
    })
  }
  return next
}

/** Applies a composer-driven model pick in the bot's owner Home Chat to relay runtime state. */
export function applyObservedOwnerHomeRun(
  bot: Bot,
  current: BotModelRelayRuntimeState,
  sessionId: string,
  run: { agent: BotAgent; options?: Readonly<Record<string, string>> },
  now: number
): ObservedRelayRunResult {
  if (!botHasModelRelayChain(bot, current.activeSlot)) {
    return { kind: 'unmanaged' }
  }
  const matchedSlot = botModelRelayMatchedSlot(bot, run)
  if (matchedSlot !== null) {
    return {
      kind: 'matched',
      slot: matchedSlot,
      nextState: applyMatchedSlot(bot, current, matchedSlot, sessionId, now, true)
    }
  }
  const parsedLaunch = botLaunchFromChoices({ options: run.options })
  const launch =
    parsedLaunch && BotLaunchSchema.safeParse(parsedLaunch).success ? parsedLaunch : undefined
  const override: ModelRelayOverride = {
    agent: run.agent,
    ...(launch ? { launch } : {}),
    sessionId,
    at: now
  }
  if (sameRelayOverride(current.override, override)) {
    return { kind: 'override', nextState: null }
  }
  return {
    kind: 'override',
    nextState: {
      ...current,
      override,
      revision: current.revision + 1
    }
  }
}

/** Reconciles a persisted temporary override after slot 1/2/3 edits or startup load. */
export function reconcileRelayOverrideWithBot(
  bot: Bot,
  current: BotModelRelayRuntimeState,
  now: number
): BotModelRelayRuntimeState {
  if (!current.override) {
    return current
  }
  if (!botHasModelRelayChain(bot, current.activeSlot)) {
    return { ...current, override: undefined }
  }
  const matched = botModelRelayOverrideMatchedSlot(bot, current.override)
  if (matched === null) {
    return current
  }
  return (
    applyMatchedSlot(bot, current, matched, current.override.sessionId, now, false) ?? {
      ...current,
      override: undefined
    }
  )
}

/** Updates relay runtime state when a bot's relay config chain is edited or cleared. */
export function applyRelayConfigStateUpdate(
  nextBot: Bot,
  current: BotModelRelayRuntimeState,
  modelRelay: BotModelRelay | null,
  previousRelay: BotModelRelay | null | undefined,
  now: number
): BotModelRelayRuntimeState {
  let next: BotModelRelayRuntimeState = { ...current, revision: current.revision + 1 }
  const nextChain = botModelRelayChain(nextBot)
  if (!nextChain.some((slot) => slot.slot === next.activeSlot)) {
    next = { ...next, activeSlot: 1, switchback: undefined, halted: undefined }
  }
  const previousBackups = new Map(
    (previousRelay?.backups ?? []).map((backup) => [backup.slot, JSON.stringify(backup)] as const)
  )
  for (const backup of modelRelay?.backups ?? []) {
    if (previousBackups.get(backup.slot) !== JSON.stringify(backup)) {
      next = clearRelayCooldown(next, backup.slot)
    }
  }
  const nextSlots = new Set((modelRelay?.backups ?? []).map((backup) => backup.slot))
  for (const slot of previousBackups.keys()) {
    if (!nextSlots.has(slot)) {
      next = clearRelayCooldown(next, slot)
    }
  }
  if (!modelRelay?.enabled && next.activeSlot > 1) {
    next = { ...next, switchback: undefined }
  }
  return reconcileRelayOverrideWithBot(nextBot, next, now)
}

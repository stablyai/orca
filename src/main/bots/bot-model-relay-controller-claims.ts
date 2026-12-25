import type { Bot } from '#shared/bot-types'
import type { BotModelRelay } from '#shared/bots/bot-model-relay'
import {
  clearRelayCooldown,
  type BotModelRelayRuntimeState
} from '#shared/bots/bot-model-relay-state'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import {
  applyRelayConfigStateUpdate,
  reconcileRelayOverrideWithBot
} from './bot-model-relay-override-state'
import type { RelaySwitchHost } from './bot-model-relay-controller-switch'
import { noteQuestionEdge } from '../runtime/orchestration/db/messages/question-edges'
import { emitBotModelRelayClaimEnded } from './bot-model-relay-registry'
import type { RelayClaim, RelayClaimTerminalEvent } from './bot-model-relay-controller-support'

const MAX_DECLINED_TURNS = 512

export function addDeclinedRelayTurn(
  declined: Set<string>,
  sessionId: string,
  turnId: string
): boolean {
  if (!turnId) {
    return false
  }
  const key = `${sessionId}:${turnId}`
  if (declined.size >= MAX_DECLINED_TURNS) {
    const oldest = declined.values().next().value
    if (oldest !== undefined) {
      declined.delete(oldest)
    }
  }
  declined.add(key)
  return true
}

export function dispatchRelayClaimTerminal(
  claim: RelayClaim,
  outcome: 'aborted' | 'halted',
  listeners: ReadonlySet<(event: RelayClaimTerminalEvent) => void>,
  warn: (message: string, error?: unknown) => void
): void {
  const event: RelayClaimTerminalEvent = {
    sessionId: claim.sessionId,
    failedTurnId: claim.failedTurnId,
    aliases: [...claim.aliases],
    outcome
  }
  noteQuestionEdge({ kind: 'relay-ended', sessionId: claim.sessionId })
  emitBotModelRelayClaimEnded(event)
  for (const listener of listeners) {
    try {
      listener(event)
    } catch (error) {
      warn('claim terminal listener failed', error)
    }
  }
}

export async function runPrimaryChangedLocked(
  host: RelaySwitchHost,
  botId: string
): Promise<(() => Promise<void>) | null> {
  await host.store.hydrate()
  const bot = host.botById(botId)
  if (!bot) {
    return null
  }
  const now = host.now()
  host.bumpUserRevision(botId)
  host.store.update(botId, (current) =>
    reconcileRelayOverrideWithBot(
      bot,
      { ...clearRelayCooldown(current, 1), revision: current.revision + 1 },
      now
    )
  )
  host.emitChanged(botId)
  const switchbackSync = await host.evaluateSwitchbackLocked(botId, now)
  if (switchbackSync) {
    return switchbackSync
  }
  return host.store.get(botId).activeSlot === 1
    ? () => host.syncActiveSlotChange(botId, 1, 1)
    : null
}

export async function runSetConfigLocked(
  host: RelaySwitchHost,
  botId: string,
  modelRelay: BotModelRelay | null,
  previousRelay: BotModelRelay | null | undefined
): Promise<{
  output: { config: BotModelRelay | null; state: BotModelRelayRuntimeState }
  syncAction: (() => Promise<void>) | null
}> {
  await host.store.hydrate()
  const bot = host.botById(botId)
  if (!bot) {
    throw new Error('bot_not_found')
  }
  const now = host.now()
  const previousSlot = host.store.get(botId).activeSlot
  const nextBot: Bot = { ...bot }
  if (modelRelay) {
    nextBot.modelRelay = modelRelay
  } else {
    delete nextBot.modelRelay
  }
  host.bumpUserRevision(botId)
  host.store.update(botId, (current) =>
    applyRelayConfigStateUpdate(nextBot, current, modelRelay, previousRelay, now)
  )
  host.emitChanged(botId)
  const switchbackSync = await host.evaluateSwitchbackLocked(botId, now)
  const { activeSlot } = host.store.get(botId)
  const backupOf = (relay: BotModelRelay | null | undefined) =>
    JSON.stringify(relay?.backups.find((backup) => backup.slot === activeSlot))
  const needsSync =
    activeSlot !== previousSlot ||
    (activeSlot > 1 && backupOf(modelRelay) !== backupOf(previousRelay))
  const syncAction =
    switchbackSync ??
    (needsSync
      ? () => host.syncActiveSlotChange(botId, previousSlot, activeSlot, { previousRelay })
      : null)
  return {
    output: {
      config: (host.botById(botId) ?? nextBot).modelRelay ?? null,
      state: host.store.get(botId)
    },
    syncAction
  }
}

/** Returns true when none of `turnIds` can still acquire a live relay claim (declined, absent,
 *  non-failure, or completed before this host attached). */
export async function turnCannotAcquireRelayClaim(args: {
  host: StructuredAgentSessionHost | null
  sessionId: string
  turnIds: readonly string[]
  declined: ReadonlySet<string>
  hostAttachedAt: number
}): Promise<boolean> {
  const { host, sessionId, turnIds, declined, hostAttachedAt } = args
  if (turnIds.length === 0) {
    return true
  }
  if (turnIds.some((id) => declined.has(`${sessionId}:${id}`))) {
    return true
  }
  if (!host || typeof host.journalReads !== 'function') {
    return false
  }
  try {
    const reads = await host.journalReads(sessionId)
    if (typeof reads?.namedTurn !== 'function' && typeof reads?.item !== 'function') {
      return false
    }
    let sawExistingTurn = false
    for (const id of turnIds) {
      let itemId: string | undefined
      if (typeof reads.namedTurn === 'function') {
        const named = await reads.namedTurn(id)
        itemId = named?.scope?.turnItemId ?? undefined
        if (itemId && declined.has(`${sessionId}:${itemId}`)) {
          return true
        }
      }
      if (typeof reads.item !== 'function') {
        if (itemId) {
          sawExistingTurn = true
        }
        continue
      }
      const item = await reads.item(itemId ?? id)
      if (!item) {
        continue
      }
      sawExistingTurn = true
      if (item.body.kind === 'turn') {
        if (item.body.state === 'completed' && item.body.outcome !== 'failure') {
          continue
        }
        if (
          item.body.completedAt !== undefined &&
          hostAttachedAt > 0 &&
          item.body.completedAt < hostAttachedAt
        ) {
          continue
        }
        return false
      }
      return false
    }
    return !sawExistingTurn || typeof reads.item === 'function'
  } catch {
    return false
  }
}

export function hasPendingClaimForSession(
  claims: ReadonlyMap<string, RelayClaim>,
  sessionId: string
): boolean {
  for (const claim of claims.values()) {
    if (claim.sessionId === sessionId && claim.state === 'pending') {
      return true
    }
  }
  return false
}

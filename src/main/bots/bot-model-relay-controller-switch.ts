import type { Bot } from '#shared/bot-types'
import {
  botModelRelayBackupSetups,
  botModelRelayPrimarySetup,
  relayBackoffMs,
  type RelaySlot,
  type RelaySlotSetup
} from '#shared/bots/bot-model-relay'
import {
  clearRelayCooldown,
  pushRelayHistory,
  withRelayCooldown,
  type BotModelRelayRuntimeState
} from '#shared/bots/bot-model-relay-state'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { SyncBotRelayOptions } from './chats/bot-launch-sync'
import { modelRelayTranslate } from './bot-model-relay-copy'
import type { BotModelRelayStore } from './bot-model-relay-store'
import {
  modelLabel,
  relayAuditId,
  type RelayClaim,
  type RelayContinuationResult,
  type RelayContinuationSend
} from './bot-model-relay-controller-support'

export type RelaySwitchHost = {
  readonly store: BotModelRelayStore
  readonly claims: Map<string, RelayClaim>
  readonly nextSends: Map<string, RelayContinuationSend>
  readonly now: () => number
  readonly hostNow: () => StructuredAgentSessionHost | null
  readonly botById: (botId: string) => Bot | undefined
  readonly userRevision: (botId: string) => number
  readonly bumpUserRevision: (botId: string) => void
  readonly emitChanged: (botId?: string) => void
  readonly turnItemId: (
    host: StructuredAgentSessionHost,
    sessionId: string,
    turnId: string
  ) => Promise<string | undefined>
  readonly aliasClaim: (sessionId: string, claim: RelayClaim, itemId: string) => void
  readonly notifyClaimTerminal: (claim: RelayClaim, outcome: 'aborted' | 'halted') => void
  readonly notifyClaimSettled: () => void
  readonly evaluateSwitchbackLocked: (
    botId: string,
    now: number
  ) => Promise<(() => Promise<void>) | void>
  readonly syncActiveSlotChange: (
    botId: string,
    from: RelaySlot,
    to: RelaySlot,
    options?: SyncBotRelayOptions
  ) => Promise<void>
  readonly sendContinuation: (args: {
    bot: Bot
    sessionId: string
    failedTurnId: string
    failedItemId?: string
    target: RelaySlotSetup
    at: number
  }) => Promise<RelayContinuationResult>
  readonly appendAuditRow: (
    host: StructuredAgentSessionHost,
    sessionId: string,
    clientMessageId: string,
    text: string,
    tone?: 'warning'
  ) => Promise<void>
}

export async function runSwitchSlotLocked(
  host: RelaySwitchHost,
  botId: string,
  slot: RelaySlot
): Promise<{
  previousSlot: RelaySlot
  clearedOverride?: SyncBotRelayOptions['clearedOverride']
  bot: Bot
}> {
  await host.store.hydrate()
  const bot = host.botById(botId)
  if (!bot) {
    throw new Error('bot_not_found')
  }
  const configured =
    slot === 1
      ? botModelRelayPrimarySetup(bot)
      : botModelRelayBackupSetups(bot.modelRelay, true).find(
          (entry) => entry.slot === slot && Boolean(entry.launch?.model)
        )
  if (!configured) {
    throw new Error('relay_slot_unconfigured')
  }
  const now = host.now()
  const previous = host.store.get(botId)
  const halted = previous.halted
  const wasHalted = halted !== undefined
  const clearedOverride = previous.override
    ? {
        sessionId: previous.override.sessionId,
        agent: previous.override.agent,
        ...(previous.override.launch?.model ? { model: previous.override.launch.model } : {}),
        ...(previous.override.launch?.options?.effort
          ? { effort: previous.override.launch.options.effort }
          : {})
      }
    : undefined
  host.bumpUserRevision(botId)

  const commitSlotState = (keepHalted: boolean): BotModelRelayRuntimeState =>
    host.store.update(botId, (current) => {
      let next: BotModelRelayRuntimeState = {
        ...clearRelayCooldown(current, slot),
        activeSlot: slot,
        since: now,
        revision: current.revision + 1,
        halted: keepHalted ? current.halted : undefined,
        override: undefined,
        manual: { slot, at: now }
      }
      if (slot > 1 && bot.modelRelay?.enabled) {
        const prevSb = current.switchback?.sourceSlot === slot ? current.switchback : undefined
        next = {
          ...next,
          switchback: {
            targetSlot: 1,
            sourceSlot: slot === 2 ? 2 : 3,
            armedAt: now,
            sessions: prevSb?.sessions ?? (halted?.sessionId ? [halted.sessionId] : []),
            ...(wasHalted
              ? {}
              : prevSb?.completedAt !== undefined
                ? { completedAt: prevSb.completedAt }
                : {})
          }
        }
      } else {
        next = { ...next, switchback: undefined }
      }
      return pushRelayHistory(next, {
        at: now,
        from: current.activeSlot,
        to: slot,
        reason: wasHalted && !keepHalted ? 'resume' : 'manual',
        actor: 'user',
        ...(halted?.sessionId ? { sessionId: halted.sessionId } : {}),
        ...(halted?.turnId ? { turnId: halted.turnId } : {})
      })
    })

  const sessionHost = host.hostNow()
  if (wasHalted && halted?.sessionId && halted.turnId) {
    if (!sessionHost) {
      // Preserve durable pause when no session host is attached to receive the retry.
      commitSlotState(true)
      host.emitChanged(botId)
    } else {
      const resumeKey = `${halted.sessionId}:${halted.turnId}`
      const resumeClaim: RelayClaim = {
        botId,
        sessionId: halted.sessionId,
        failedTurnId: halted.turnId,
        fromSlot: halted.fromSlot,
        reason: halted.reason ?? 'provider_unavailable',
        baseRevision: previous.revision,
        baseUserRevision: host.userRevision(botId),
        at: now,
        state: 'pending',
        aliases: [halted.turnId]
      }
      host.claims.set(resumeKey, resumeClaim)
      const named = await host.turnItemId(sessionHost, halted.sessionId, halted.turnId)
      if (named) {
        host.aliasClaim(halted.sessionId, resumeClaim, named)
      }
      const sent = await host.sendContinuation({
        bot,
        sessionId: halted.sessionId,
        failedTurnId: halted.turnId,
        failedItemId: named,
        target: configured,
        at: now
      })
      if (sent.kind === 'ok') {
        await host.appendAuditRow(
          sessionHost,
          halted.sessionId,
          relayAuditId('retry', halted.sessionId, halted.turnId, slot),
          modelRelayTranslate(
            'retry',
            'Model relay: retrying Model {{slot}} ({{model}}) for the paused task.',
            { slot, model: modelLabel(configured) }
          )
        )
        commitSlotState(false)
        resumeClaim.state = 'continued'
        resumeClaim.nextSend = sent.send
        for (const alias of resumeClaim.aliases) {
          host.nextSends.set(`${halted.sessionId}:${alias}`, sent.send)
        }
        host.notifyClaimSettled()
        host.emitChanged(botId)
      } else if (sent.kind === 'superseded') {
        resumeClaim.state = 'aborted'
        host.notifyClaimTerminal(resumeClaim, 'aborted')
        commitSlotState(false)
        host.emitChanged(botId)
      } else {
        resumeClaim.state = 'halted'
        host.store.update(botId, (current) => ({
          ...withRelayCooldown(current, slot, {
            at: now,
            until: now + relayBackoffMs('switch_failed', 1, undefined, now),
            reason: 'switch_failed',
            detail: sent.detail
          }),
          halted: {
            at: now,
            fromSlot: slot,
            failures: [
              { slot, reason: 'switch_failed', ...(sent.detail ? { detail: sent.detail } : {}) }
            ],
            sessionId: halted.sessionId,
            turnId: halted.turnId,
            reason: 'switch_failed'
          },
          revision: current.revision + 1
        }))
        host.notifyClaimTerminal(resumeClaim, 'halted')
        host.emitChanged(botId)
      }
    }
  } else {
    commitSlotState(false)
    host.emitChanged(botId)
  }
  return {
    previousSlot: previous.activeSlot,
    clearedOverride,
    bot: host.botById(botId) ?? bot
  }
}

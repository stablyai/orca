import type { Bot } from '#shared/bot-types'
import {
  botModelRelayPrimarySetup,
  type RelaySlot,
  type RelaySlotSetup
} from '#shared/bots/bot-model-relay'
import type {
  AgentSessionChangeOrigin,
  StructuredAgentSessionStagedTargetSelection
} from '#shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import { refuseUnsupportedTargetPick } from '../native-chat/agent-session-wire/operations/structured-agent-session-target-selection'
import type { BotModelRelayController } from './bot-model-relay-controller'

export type SyncBotRelayOptions = {
  /** Prior relay config when backups were edited or cleared so chats on removed agents return to Model 1. */
  previousRelay?: Bot['modelRelay'] | null
  /** Baseline composer override explicitly cleared by the owner via switchSlot; preserves newer picks. */
  clearedOverride?: {
    sessionId: string
    agent: string
    model?: string
    effort?: string
  }
}

/** Clears a composer-staged override target after an explicit switchSlot only if still unchanged. */
export async function clearOwnerOverrideStagedTarget(
  host: StructuredAgentSessionHost,
  targetIds: readonly string[],
  effectiveAgent: Bot['agent'],
  targetSelection: { agent: Bot['agent']; options?: Record<string, string> },
  changedBy: AgentSessionChangeOrigin,
  cleared: SyncBotRelayOptions['clearedOverride']
): Promise<void> {
  if (!cleared || !targetIds.includes(cleared.sessionId)) {
    return
  }
  const rec = host.deps.store.getRecord(cleared.sessionId)
  const staged = rec?.stagedTargetSelection
  if (
    !rec ||
    !staged ||
    staged.agent !== cleared.agent ||
    (staged.options?.model ?? undefined) !== cleared.model ||
    (staged.options?.effort ?? undefined) !== cleared.effort
  ) {
    return
  }
  const nextTarget: StructuredAgentSessionStagedTargetSelection | null =
    rec.provider === effectiveAgent || refuseUnsupportedTargetPick(host.deps, rec, effectiveAgent)
      ? null
      : { ...targetSelection, changedBy }
  await host.deps.store.updateRecord(cleared.sessionId, {
    kind: 'staged-target-selection',
    targetSelection: nextTarget,
    now: Date.now()
  })
  host.publishWorkChanged(cleared.sessionId)
}

type RelayHost = { modelRelay?: Pick<BotModelRelayController, 'effectiveSetup'> } | null | undefined

/** The setup a bot currently runs on, falling back to its primary when relay is absent or not attached. */
export function resolveBotRelaySetup(
  host: RelayHost,
  bot: Bot
): { setup: RelaySlotSetup; activeSlot: RelaySlot } {
  const resolved = host?.modelRelay?.effectiveSetup(bot)
  if (resolved) {
    return resolved
  }
  return { setup: botModelRelayPrimarySetup(bot), activeSlot: 1 }
}

/** The bot as a new chat, automation or connector run should see it (effective agent and launch). */
export function botWithEffectiveSetup(host: RelayHost, bot: Bot): Bot {
  const { setup } = resolveBotRelaySetup(host, bot)
  if (
    setup.agent === bot.agent &&
    setup.launch?.model === bot.launch?.model &&
    JSON.stringify(setup.launch?.options ?? {}) === JSON.stringify(bot.launch?.options ?? {})
  ) {
    return bot
  }
  const next: Bot = { ...bot, agent: setup.agent }
  if (setup.launch) {
    next.launch = setup.launch
  } else {
    delete next.launch
  }
  return next
}

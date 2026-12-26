import type { Bot, BotAgent } from '#shared/bot-types'
import { BotLaunchSchema, botLaunchWithPicks, type BotLaunch } from '#shared/bots/chats/bot-launch'
import {
  botModelRelayChain,
  type BotModelRelay,
  type RelayFailureReason,
  type RelaySlot
} from '#shared/bots/bot-model-relay'
import type { BotModelRelayRuntimeState, RelayCooldown } from '#shared/bots/bot-model-relay-state'
import { getAgentSessionOptionLaunchCatalog } from '#shared/agent-session/options/agent-session-option-catalog'
import { sayNativeChatSessionOptionTranslated as say } from '@/components/native-chat/session/options/controls/native-chat-session-option-labels-text'
import { nativeChatSessionChoiceShortLabel } from '#shared/native-chat/input/session-options/native-chat-session-option-labels'
import type { useTranslate } from '@/i18n/use-translate'
import type { RelayPickerResult } from './bot-model-relay-picker'

export type Translate = ReturnType<typeof useTranslate>

export type SlotView = {
  slot: RelaySlot
  configured: boolean
  agent: BotAgent
  launch?: BotLaunch
}

export type ConfirmState = {
  slot: RelaySlot
  kind: 'switch' | 'retry'
  done: boolean
}

export type RelayStatusKind = 'error' | 'caution' | 'ok' | 'muted'

export function relayEffortText(effort: string | undefined): string | null {
  if (!effort?.trim()) {
    return null
  }
  return nativeChatSessionChoiceShortLabel({ value: effort, label: effort }, say, 'effort')
}

export function relayModelLabel(
  agent: BotAgent,
  modelId: string | undefined,
  labels?: ReadonlyMap<string, string>
): string | null {
  if (!modelId) {
    return null
  }
  const seed = getAgentSessionOptionLaunchCatalog(agent)?.models.find(
    (model) => model.id === modelId
  )
  return (
    labels?.get(`${agent}:${modelId}`) ??
    seed?.label ??
    (modelId.slice(modelId.lastIndexOf('/') + 1) || modelId)
  )
}

export function relayLaunchFromPick(
  currentAgent: BotAgent | undefined,
  currentLaunch: BotLaunch | undefined,
  result: Extract<RelayPickerResult, { clear: false }>
): BotLaunch | undefined {
  const base = currentAgent === result.agent ? currentLaunch : undefined
  const picks = [
    { modelId: result.model, optionId: 'model', value: result.model },
    ...(result.effort ? [{ modelId: result.model, optionId: 'effort', value: result.effort }] : [])
  ]
  const next = botLaunchWithPicks(result.agent, base, picks)
  if (!next || !BotLaunchSchema.safeParse(next).success) {
    return undefined
  }
  return next
}

export function remainingLabel(ms: number): string {
  if (ms <= 0) {
    return ''
  }
  const seconds = Math.ceil(ms / 1000)
  if (seconds < 60) {
    return `${seconds}s`
  }
  const minutes = Math.ceil(seconds / 60)
  if (minutes < 60) {
    return `${minutes}m`
  }
  const hours = Math.ceil(minutes / 60)
  return hours < 48 ? `${hours}h` : `${Math.ceil(hours / 24)}d`
}

export function relayReasonText(t: Translate, reason: RelayFailureReason): string {
  switch (reason) {
    case 'usage_limit':
      return t('bots.modelRelay.reason.usageLimit', 'usage limit reached')
    case 'rate_limited':
      return t('bots.modelRelay.reason.rateLimited', 'rate limited')
    case 'auth':
      return t('bots.modelRelay.reason.auth', 'sign-in or auth failed')
    case 'provider_exit':
      return t('bots.modelRelay.reason.providerExit', 'engine exited or crashed')
    case 'provider_unavailable':
      return t('bots.modelRelay.reason.providerUnavailable', 'engine or service unavailable')
    case 'switch_failed':
      return t('bots.modelRelay.reason.switchFailed', 'could not switch')
  }
}

export function relaySlotViews(bot: Bot, config: BotModelRelay | null): SlotView[] {
  const primary: SlotView = {
    slot: 1,
    configured: true,
    agent: bot.agent,
    ...(bot.launch ? { launch: bot.launch } : {})
  }
  const backups: SlotView[] = ([2, 3] as const).map((slot) => {
    const backup = config?.backups.find((entry) => entry.slot === slot)
    return {
      slot,
      configured: Boolean(backup?.launch?.model),
      agent: backup?.agent ?? bot.agent,
      ...(backup?.launch ? { launch: backup.launch } : {})
    }
  })
  return [primary, ...backups]
}

export function relayUsedBy(slots: readonly SlotView[]): Map<string, RelaySlot> {
  const map = new Map<string, RelaySlot>()
  for (const slot of slots) {
    const model = slot.launch?.model
    if (slot.configured && model) {
      map.set(`${slot.agent}:${model}`, slot.slot)
    }
  }
  return map
}

export function relaySlotModelText(
  t: Translate,
  slot: SlotView,
  inheritedLabel: string | undefined,
  labels?: ReadonlyMap<string, string>
): string {
  const model = relayModelLabel(slot.agent, slot.launch?.model, labels)
  if (model) {
    return model
  }
  if (slot.slot === 1) {
    return inheritedLabel ?? t('bots.modelRelay.followDefaults', 'Chat default')
  }
  return t('bots.modelRelay.addBackupModel', 'Add backup model')
}

export function relayChainSlots(bot: Bot, slots: readonly SlotView[]): RelaySlot[] {
  const chain = botModelRelayChain(bot)
  return chain.length > 1
    ? chain.map((slot) => slot.slot)
    : slots.filter((slot) => slot.configured).map((slot) => slot.slot)
}

export function activeCooldown(
  cooldowns: NonNullable<BotModelRelayRuntimeState['cooldowns']>,
  slot: RelaySlot,
  now: number
): RelayCooldown | undefined {
  const cooldown = cooldowns[String(slot)]
  return cooldown && cooldown.until > now ? cooldown : undefined
}

export function relayStatusView(
  t: Translate,
  args: {
    halted: BotModelRelayRuntimeState['halted']
    overrideLabel?: string | null
    enabled: boolean
    activeSlot: RelaySlot
    taskDone: boolean
    primaryCooldown: RelayCooldown | undefined
    switchbackPendingWorking: boolean
    switchbackPendingCooling: boolean
    justSwitchedBack: boolean
    chainSlots: readonly RelaySlot[]
    now: number
  }
): { kind: RelayStatusKind; title: string | null; body: string } {
  const {
    halted,
    overrideLabel,
    enabled,
    activeSlot,
    taskDone,
    primaryCooldown,
    switchbackPendingWorking,
    switchbackPendingCooling,
    justSwitchedBack,
    chainSlots,
    now
  } = args
  if (halted) {
    return {
      kind: 'error',
      title:
        halted.failures.length >= 3
          ? t('bots.modelRelay.haltedAllTitle', 'All three models failed; retrying is stopped')
          : t('bots.modelRelay.haltedTaskTitle', 'Task paused'),
      body: enabled
        ? t(
            'bots.modelRelay.haltedBodyEnabled',
            'Progress is kept. Edit a model or retry to continue.'
          )
        : t(
            'bots.modelRelay.haltedBodyDisabled',
            'Automatic relay is off. Choose a model manually to continue.'
          )
    }
  }
  if (overrideLabel) {
    return {
      kind: 'caution',
      title: null,
      body: t(
        'bots.modelRelay.temporaryOverride',
        'This chat is temporarily using {{model}}; Model 1 is unchanged. Pick any slot above to switch back.',
        { model: overrideLabel }
      )
    }
  }
  if (switchbackPendingCooling) {
    return {
      kind: 'caution',
      title: null,
      body: t(
        'bots.modelRelay.doneWaitingPrimary',
        'Task completed; switching back to Model 1 after its cooldown ends.'
      )
    }
  }
  if (activeSlot > 1 && taskDone) {
    return {
      kind: 'ok',
      title: null,
      body: t('bots.modelRelay.doneKeeping', 'Task completed; still using Model {{slot}}.', {
        slot: activeSlot
      })
    }
  }
  if (!enabled) {
    return {
      kind: 'muted',
      title: null,
      body: t(
        'bots.modelRelay.autoOffHint',
        'Automatic relay is off. Click a model to switch to it; a failed task waits for you.'
      )
    }
  }
  if (switchbackPendingWorking && primaryCooldown) {
    return {
      kind: 'caution',
      title: `${t('bots.modelRelay.reasonLabel', 'Reason')}: ${relayReasonText(t, primaryCooldown.reason)} · ${t('bots.modelRelay.remainingLabel', 'recovering in {{time}}', { time: remainingLabel(primaryCooldown.until - now) })}`,
      body: t(
        'bots.modelRelay.workingWaitingPrimary',
        'Model 1 {{reason}}. Model {{slot}} is continuing the task; it will switch back after the task completes and Model 1 recovers.',
        { reason: relayReasonText(t, primaryCooldown.reason), slot: activeSlot }
      )
    }
  }
  if (switchbackPendingWorking) {
    return {
      kind: 'muted',
      title: null,
      body: t(
        'bots.modelRelay.workingAuto',
        'Model {{slot}} is running; it switches back to Model 1 after the task completes.',
        { slot: activeSlot }
      )
    }
  }
  if (justSwitchedBack) {
    return {
      kind: 'ok',
      title: null,
      body: t('bots.modelRelay.doneOnPrimary', 'Task completed; the next task uses Model 1.')
    }
  }
  if (chainSlots.length <= 1) {
    return {
      kind: 'muted',
      title: null,
      body: t('bots.modelRelay.needBackupHint', 'Add a backup model to enable automatic relay.')
    }
  }
  return {
    kind: 'muted',
    title: null,
    body: t(
      'bots.modelRelay.chainHint',
      'Relays {{order}}; returns to Model 1 after the task completes.',
      { order: chainSlots.join(' → ') }
    )
  }
}

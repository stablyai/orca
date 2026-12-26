import { toast } from 'sonner'
import type { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '#shared/bot-types'
import {
  BotModelRelaySchema,
  type BotModelRelay,
  type RelayFailureReason,
  type RelaySlot
} from '#shared/bots/bot-model-relay'
import type { BotModelRelayRuntimeState } from '#shared/bots/bot-model-relay-state'
import { botErrorMessage } from '../core/bot-presentation'
import type { RelayPickerResult } from './bot-model-relay-picker'
import type { useBotModelRelay } from './use-bot-model-relay'
import { relayOverrideDisplayText } from './use-relay-model-labels'
import {
  activeCooldown,
  relayChainSlots,
  relayLaunchFromPick,
  relaySlotModelText,
  relayStatusView,
  type ConfirmState,
  type SlotView
} from './bot-model-relay-view'

export async function runWithPending(
  setPending: (value: boolean) => void,
  work: () => Promise<void>,
  onError: (cause: unknown) => void
): Promise<void> {
  setPending(true)
  try {
    await work()
  } catch (cause) {
    onError(cause)
  } finally {
    setPending(false)
  }
}

function resolvePickerCurrent(
  bot: Bot,
  slotViews: readonly SlotView[],
  pickerSlot: RelaySlot | null
) {
  if (pickerSlot === null) {
    return null
  }
  const slot = slotViews.find((entry) => entry.slot === pickerSlot)
  if (!slot?.configured || !slot.launch?.model) {
    return pickerSlot === 1 ? { agent: slot?.agent ?? bot.agent, launch: slot?.launch } : null
  }
  return { agent: slot.agent, launch: slot.launch }
}

function buildNextBackupRelay(
  config: BotModelRelay | null,
  slot: 2 | 3,
  existing: SlotView | undefined,
  result: RelayPickerResult
): { ok: true; next: BotModelRelay | null } | { ok: false } {
  const backups = (config?.backups ?? []).filter((backup) => backup.slot !== slot)
  if (!result.clear) {
    const launch = relayLaunchFromPick(existing?.agent, existing?.launch, result)
    if (!launch?.model) {
      return { ok: false }
    }
    backups.push({ slot, enabled: true, agent: result.agent, launch })
  }
  backups.sort((left, right) => left.slot - right.slot)
  const next: BotModelRelay | null =
    backups.length === 0 && config?.enabled !== true
      ? null
      : { enabled: config?.enabled ?? false, backups }
  if (next === null) {
    return { ok: true, next: null }
  }
  const parsed = BotModelRelaySchema.safeParse(next)
  return parsed.success ? { ok: true, next: parsed.data } : { ok: false }
}

function buildFailuresMap(
  halted: BotModelRelayRuntimeState['halted']
): Map<RelaySlot, { reason: RelayFailureReason; detail?: string }> {
  const map = new Map<RelaySlot, { reason: RelayFailureReason; detail?: string }>()
  for (const failure of halted?.failures ?? []) {
    map.set(failure.slot, failure)
  }
  return map
}

export function deriveRelaySectionView(args: {
  t: ReturnType<typeof useTranslate>
  bot: Bot
  config: BotModelRelay | null
  state: BotModelRelayRuntimeState | null
  slotViews: readonly SlotView[]
  modelLabels: ReadonlyMap<string, string>
  inheritedLabel: string | undefined
  pickerSlot: RelaySlot | null
  confirm: ConfirmState | null
  now: number
}) {
  const {
    t,
    bot,
    config,
    state,
    slotViews,
    modelLabels,
    inheritedLabel,
    pickerSlot,
    confirm,
    now
  } = args
  const enabled = config?.enabled === true
  const activeSlot = state?.activeSlot ?? 1
  const halted = state?.halted
  const cooldowns = state?.cooldowns ?? {}
  const switchback = state?.switchback?.sourceSlot === activeSlot ? state.switchback : undefined
  const taskDone = switchback?.completedAt !== undefined
  const primaryCooldown = activeCooldown(cooldowns, 1, now)
  const confirmSlot = confirm ? slotViews.find((entry) => entry.slot === confirm.slot) : null
  const confirmModel = confirmSlot
    ? relaySlotModelText(t, confirmSlot, inheritedLabel, modelLabels)
    : ''
  const lastSwitchback = state?.history[0]
  const justSwitchedBack =
    activeSlot === 1 &&
    lastSwitchback?.reason === 'switchback' &&
    now - lastSwitchback.at < 5 * 60_000
  const status = relayStatusView(t, {
    halted,
    overrideLabel: relayOverrideDisplayText(state?.override, modelLabels),
    enabled,
    activeSlot,
    taskDone,
    primaryCooldown,
    switchbackPendingWorking: Boolean(enabled && activeSlot > 1 && switchback && !taskDone),
    switchbackPendingCooling: Boolean(
      enabled && activeSlot > 1 && switchback && taskDone && primaryCooldown
    ),
    justSwitchedBack,
    chainSlots: relayChainSlots(bot, slotViews),
    now
  })
  const pickerCanClear = Boolean(
    pickerSlot !== null &&
    pickerSlot > 1 &&
    pickerSlot !== activeSlot &&
    slotViews.find((entry) => entry.slot === pickerSlot)?.configured
  )
  return {
    enabled,
    activeSlot,
    halted,
    cooldowns,
    taskDone,
    failuresOfSlot: buildFailuresMap(halted),
    pickerCurrent: resolvePickerCurrent(bot, slotViews, pickerSlot),
    pickerCanClear,
    confirmModel,
    status
  }
}

export async function commitRelayPickerResult(args: {
  slot: RelaySlot
  result: RelayPickerResult
  config: BotModelRelay | null
  slotViews: readonly SlotView[]
  invalidMsg: string
  setPrimary: ReturnType<typeof useBotModelRelay>['setPrimary']
  setRelay: ReturnType<typeof useBotModelRelay>['setRelay']
  onDone: () => void
}): Promise<void> {
  const { slot, result, config, slotViews, invalidMsg, setPrimary, setRelay, onDone } = args
  const existing = slotViews.find((entry) => entry.slot === slot)
  try {
    if (slot === 1) {
      if (result.clear) {
        return
      }
      const launch = relayLaunchFromPick(existing?.agent, existing?.launch, result)
      if (!launch?.model) {
        toast.error(invalidMsg)
        return
      }
      if (await setPrimary(result.agent, launch)) {
        onDone()
      }
      return
    }
    const built = buildNextBackupRelay(config, slot, existing, result)
    if (!built.ok) {
      toast.error(invalidMsg)
      return
    }
    await setRelay(built.next)
    onDone()
  } catch (cause) {
    toast.error(botErrorMessage(cause))
  }
}

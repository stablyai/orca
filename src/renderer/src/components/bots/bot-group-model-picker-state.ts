// Helpers and RPC writer for the group chat per-bot model picker.
import { callBotGroupRpc } from '@/lib/bot-group-rpc'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup, BotGroupMember } from '../../../../shared/bots/bot-group'
import type { BotGroupSetModelResult } from '../../../../shared/bots/bot-group-model-types'
import type {
  SessionOptionDescriptor,
  SessionOptionsSurface
} from '../../../../shared/native-chat/input/native-chat-session-options'
import {
  nativeChatModelPillLabel,
  nativeChatOptionValuesLabel
} from '../../../../shared/native-chat/input/session-options/native-chat-session-option-labels'
import { sortNativeChatSessionOptions } from '../../../../shared/native-chat/input/session-options/native-chat-session-option-snapshot'
import { sayNativeChatSessionOptionTranslated as say } from '../native-chat/session/options/controls/native-chat-session-option-labels-text'

export type BotGroupModelSession = {
  optionSnapshot: SessionOptionDescriptor[]
  optionSurface: SessionOptionsSurface
  isWorking: boolean
}

export type BotGroupModelEntry = {
  bot: Bot
  member: BotGroupMember
  session?: BotGroupModelSession
}

export function modelDescriptorOf(
  entry: BotGroupModelEntry | undefined
): SessionOptionDescriptor | null {
  return entry?.session?.optionSnapshot.find((item) => item.category === 'model') ?? null
}

export function extraOptionsOf(entry: BotGroupModelEntry | undefined): SessionOptionDescriptor[] {
  if (!entry?.session) {
    return []
  }
  return sortNativeChatSessionOptions(entry.session.optionSnapshot).filter(
    (item) => item.id !== 'interactionMode'
  )
}

export function resolvedModelLabel(entry: BotGroupModelEntry): string | null {
  const descriptor = modelDescriptorOf(entry)
  if (descriptor && descriptor.valueSource !== 'unknown') {
    return nativeChatModelPillLabel(descriptor, say)
  }
  return entry.member.model ?? entry.bot.launch?.model ?? null
}

export function summarizeBotGroupModelTrigger(
  entries: readonly BotGroupModelEntry[],
  recipientEntry: BotGroupModelEntry | undefined,
  labels: {
    modelWord: string
    modelsWord: string
    defaultShort: string
    overrideCount: (count: number) => string
    triggerBot: (name: string, model: string) => string
    triggerAccessible: string
  }
): {
  modelLabel: string
  optionsLabel: string
  tooltipLabel: string
  accessibleName: string
} {
  const recipientModel = modelDescriptorOf(recipientEntry)
  const recipientOptions = extraOptionsOf(recipientEntry)
  const overrideCount = entries.filter((entry) => Boolean(entry.member.model)).length
  const distinctLabels = new Set(
    entries
      .map((entry) => resolvedModelLabel(entry))
      .filter((label): label is string => Boolean(label))
  )
  const singleSharedLabel =
    !recipientEntry &&
    distinctLabels.size === 1 &&
    entries.every((entry) => resolvedModelLabel(entry) !== null)
      ? [...distinctLabels][0]
      : null

  const modelLabel = recipientEntry
    ? (resolvedModelLabel(recipientEntry) ??
      (recipientModel ? nativeChatModelPillLabel(recipientModel, say) : labels.modelWord))
    : (singleSharedLabel ?? labels.modelsWord)
  const optionsLabel = recipientEntry
    ? nativeChatOptionValuesLabel(recipientOptions, say)
    : overrideCount > 0 && entries.length > 1
      ? labels.overrideCount(overrideCount)
      : ''

  const tooltipLabel = recipientEntry
    ? `${recipientEntry.bot.name} · ${modelLabel}${optionsLabel ? ` · ${optionsLabel}` : ''}`
    : entries
        .map((entry) => `${entry.bot.name}: ${resolvedModelLabel(entry) ?? labels.defaultShort}`)
        .join(' · ')

  const accessibleName = recipientEntry
    ? labels.triggerBot(recipientEntry.bot.name, modelLabel)
    : labels.triggerAccessible

  return { modelLabel, optionsLabel, tooltipLabel, accessibleName }
}

export async function writeBotGroupModelOverride(args: {
  group: BotGroup
  threadId: string | undefined
  entry: BotGroupModelEntry
  model: string | null
  onGroupChange: (group: BotGroup) => void
}): Promise<void> {
  try {
    const result = await callBotGroupRpc<BotGroupSetModelResult>(
      args.group,
      'bots.groups.setModel',
      {
        groupId: args.group.id,
        ...(args.threadId ? { threadId: args.threadId } : {}),
        botId: args.entry.bot.id,
        model: args.model
      }
    )
    args.onGroupChange(result.group)
  } catch (error) {
    if (
      args.model !== null &&
      args.entry.session &&
      error instanceof RuntimeRpcCallError &&
      error.code === 'method_not_found'
    ) {
      await args.entry.session.optionSurface.setOption('model', args.model)
      return
    }
    throw error
  }
}

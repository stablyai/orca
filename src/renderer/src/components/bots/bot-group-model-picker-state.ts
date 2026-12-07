// Helpers and RPC writer for the group chat per-bot model picker.
import { translate } from '@/i18n/i18n'
import { callBotGroupRpc } from '@/lib/bot-group-rpc'
import { callBotRpc, type BotOnHost } from '@/lib/bot-hosts'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup, BotGroupMember } from '../../../../shared/bots/bot-group'
import type {
  BotGroupMemberModelInfo,
  BotGroupModelsResult,
  BotGroupSetModelResult,
  BotModelSource
} from '../../../../shared/bots/bot-group-model-types'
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
  /** Resolved non-override model source from `bots.groups.models` or tests/fixtures. */
  defaultSource?: BotModelSource
}

export function resolvedDefaultSourceOf(
  info: Pick<BotGroupMemberModelInfo, 'source' | 'botModel'>
): BotModelSource {
  if (info.source === 'bot' || (info.source === 'group' && info.botModel !== null)) {
    return 'bot'
  }
  return info.source === 'agent-default' ? 'agent-default' : 'default'
}

export async function readBotGroupDefaultSources(args: {
  host: BotOnHost
  groupId: string
  threadId: string | undefined
}): Promise<ReadonlyMap<string, BotModelSource>> {
  const result = await callBotRpc<BotGroupModelsResult>(args.host, 'bots.groups.models', {
    groupId: args.groupId,
    ...(args.threadId ? { threadId: args.threadId } : {})
  })
  return new Map(result.members.map((member) => [member.botId, resolvedDefaultSourceOf(member)]))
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

export type WriteBotGroupModelOverrideResult = {
  /** Resolved source returned by the host after applying or resetting the override. */
  source?: BotModelSource
  /** Explicit notice shown when a legacy host accepted a session-only fallback instead of saving a group override. */
  fallbackNotice?: string
}

export function mergeScopedDefaultSources(
  current: ReadonlyMap<string, BotModelSource>,
  roomScope: string,
  sources: ReadonlyMap<string, BotModelSource>
): ReadonlyMap<string, BotModelSource> {
  const next = new Map(current)
  for (const [botId, source] of sources) {
    next.set(`${roomScope}:${botId}`, source)
  }
  return next
}

export function focusPopoverSearchInput(event: Event): void {
  const content = event.currentTarget
  if (!(content instanceof HTMLElement)) {
    return
  }
  const search = content.querySelector<HTMLElement>('[cmdk-input]')
  if (search) {
    event.preventDefault()
    search.focus({ preventScroll: true })
  }
}

export function togglePendingOptionKey(
  current: ReadonlySet<string>,
  optionKey: string,
  pick: unknown
): ReadonlySet<string> {
  const next = new Set(current)
  if (pick === null) {
    next.delete(optionKey)
  } else {
    next.add(optionKey)
  }
  return next
}

export function activePendingOptionIdsOf(
  pendingOptionKeys: ReadonlySet<string>,
  activeSessionId: string
): ReadonlySet<string> {
  const prefix = `${activeSessionId}:`
  const ids = new Set<string>()
  for (const key of pendingOptionKeys) {
    if (key.startsWith(prefix)) {
      ids.add(key.slice(prefix.length))
    }
  }
  return ids
}

export async function runBotGroupModelWrite(args: {
  group: BotGroup
  threadId: string | undefined
  entry: BotGroupModelEntry
  model: string | null
  onGroupChange: (group: BotGroup) => void
  onSetModelOverride?: (botId: string, model: string | null) => Promise<void>
  onResetSource: (source: BotModelSource) => void
  onNotice: (message: string) => void
  onError: (error: unknown) => void
  onSettled: () => void
}): Promise<void> {
  try {
    if (args.onSetModelOverride) {
      await args.onSetModelOverride(args.entry.bot.id, args.model)
      return
    }
    const outcome = await writeBotGroupModelOverride({
      group: args.group,
      threadId: args.threadId,
      entry: args.entry,
      model: args.model,
      onGroupChange: args.onGroupChange
    })
    if (outcome.source && args.model === null) {
      args.onResetSource(outcome.source)
    }
    if (outcome.fallbackNotice) {
      args.onNotice(outcome.fallbackNotice)
    }
  } catch (error) {
    args.onError(error)
  } finally {
    args.onSettled()
  }
}

export async function writeBotGroupModelOverride(args: {
  group: BotGroup
  threadId: string | undefined
  entry: BotGroupModelEntry
  model: string | null
  onGroupChange: (group: BotGroup) => void
}): Promise<WriteBotGroupModelOverrideResult> {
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
    return { source: result.source }
  } catch (error) {
    if (error instanceof RuntimeRpcCallError && error.code === 'method_not_found') {
      if (args.model !== null && args.entry.session) {
        await args.entry.session.optionSurface.setOption('model', args.model)
        return {
          fallbackNotice: translate(
            'bots.groups.models.overrideFallbackNotice',
            'Applied to this session only. Update Orca on this host to save per-group model overrides.'
          )
        }
      }
      throw new Error(
        translate(
          'bots.groups.models.needsHostUpdate',
          'Update Orca on this host to manage per-group model overrides.'
        )
      )
    }
    throw error
  }
}

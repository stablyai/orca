import { toast } from 'sonner'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { botRefKey } from '@/lib/bot-hosts'
import { callBotGroupRpc } from '@/lib/bot-group-rpc'
import { refreshBotGroups } from '@/lib/bot-group-list'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { openCreatedBotGroup } from './bot-create-open'
import { presetPick, remoteRoster } from './bot-group-members-dialog-roster'
import type { BotGroupPreset } from './bot-group-presets'
import { botErrorText } from './bot-presentation'

/** Creates a group, or updates `group`, with these bots in pick order. */
export async function saveBotGroupRoster({
  group,
  name,
  order,
  allBots,
  canMix
}: {
  group?: BotGroup
  name: string
  order: readonly string[]
  allBots: readonly Bot[]
  canMix: boolean
}): Promise<BotGroup> {
  const picked = order.flatMap((key) => allBots.find((bot) => botRefKey(bot) === key) ?? [])
  // A group whose bots share a computer lives there; one spanning computers lives here.
  const spans =
    new Set(picked.map((bot) => bot.hostId)).size > 1 || (group?.remoteMembers?.length ?? 0) > 0
  const host = group ?? (spans ? { hostId: LOCAL_EXECUTION_HOST_ID } : picked[0])
  const local = picked.filter((bot) => bot.hostId === host.hostId)
  const remoteBots =
    canMix && host.hostId === LOCAL_EXECUTION_HOST_ID
      ? remoteRoster(order, allBots, group)
      : undefined
  const roster = {
    name,
    botIds: local.map((bot) => bot.id),
    // Sent only where a room spans computers, so a same-computer room's call is as before.
    ...(spans && remoteBots ? { remoteBots } : {})
  }
  const { group: saved } = await callBotGroupRpc<{ group: BotGroup }>(
    host,
    group ? 'bots.groups.update' : 'bots.groups.create',
    group ? { groupId: group.id, revision: group.revision, ...roster } : roster
  )
  await refreshBotGroups()
  return saved
}

/** Starts a group from a preset in one step. False when the preset needs the dialog: some of its
 *  bots are gone or blocked, fewer than two are left, a group across computers lacks a bot here,
 *  or a bot on another computer never chatted. */
export async function startBotGroupPreset(
  preset: BotGroupPreset,
  bots: readonly Bot[]
): Promise<boolean> {
  const canMix = !isPairedWebClientWindow()
  const order = presetPick(preset.botKeys, bots, canMix)
  const hosts = new Set(
    order.map((key) => bots.find((bot) => botRefKey(bot) === key)?.hostId ?? null)
  )
  const needsLocal = canMix && hosts.size > 1 && !hosts.has(LOCAL_EXECUTION_HOST_ID)
  const name = preset.name.trim()
  if (order.length !== preset.botKeys.length || order.length < 2 || needsLocal || !name) {
    return false
  }
  if (canMix && hosts.size > 1) {
    try {
      remoteRoster(order, bots, undefined)
    } catch {
      return false
    }
  }
  try {
    await openCreatedBotGroup(await saveBotGroupRoster({ name, order, allBots: bots, canMix }))
  } catch (error) {
    toast.error(botErrorText(error))
  }
  return true
}

import { BOT_CHAT_ID_PREFIX } from '../../../../shared/bots/bot-chat-row'
import { BotChatPlace } from '../../../../shared/rpc-contract/bots-params'
import { readSharedBotChatTreeParts } from '../../../bots/bot-chat-tree-host'
import { LOOK_AROUND_REFUSAL } from '../../../bots/bot-look-around-policy'
import {
  availablePlacementChats,
  editWorkspaceChatPlacement
} from '../../../bots/bot-workspace-chat-placement'
import { defineMethod, InvalidArgumentError, notShared } from '../core'
import { botNamed } from './bots-caller-bot'

export const BOT_CHATS_PLACE_METHOD = defineMethod({
  name: 'bots.chats.place',
  ...notShared('workspace'),
  params: BotChatPlace,
  handler: async (
    { bot: selector, worktreeId, chatId, callerSessionId },
    { runtime, pairedDeviceId }
  ) => {
    const bot = botNamed(runtime, selector)
    if (
      pairedDeviceId === undefined &&
      callerSessionId &&
      runtime.lookAround?.botOfLook(callerSessionId)
    ) {
      throw new InvalidArgumentError(LOOK_AROUND_REFUSAL)
    }
    const parts = await readSharedBotChatTreeParts(runtime, { botId: bot.id })
    const instanceId =
      parts.handedWorkspaces.has(worktreeId) &&
      runtime.requireStore().getWorktreeMeta(worktreeId)?.instanceId
    if (!instanceId) {
      throw new InvalidArgumentError(
        'Expected the exact id of a worktree under this bot on its host.'
      )
    }
    const available = availablePlacementChats(parts.tree.chats)
    let previousChatId: string | null = null
    let saved = bot
    if (chatId !== undefined) {
      const raw = chatId.trim()
      const target =
        raw === 'auto'
          ? null
          : parts.rootOf(
              raw.startsWith(BOT_CHAT_ID_PREFIX) ? raw.slice(BOT_CHAT_ID_PREFIX.length) : raw
            )
      if (target !== null && !available.has(target)) {
        throw new InvalidArgumentError('Choose an open chat of this bot from orca bot chats.')
      }
      saved = await runtime.bots.update(bot.id, (current) => {
        previousChatId =
          current.workspaceChatPlacements?.find((entry) => entry.instanceId === instanceId)
            ?.chatId ?? null
        return editWorkspaceChatPlacement(current, instanceId, target)
      })
    }
    const choice =
      saved.workspaceChatPlacements?.find((entry) => entry.instanceId === instanceId)?.chatId ??
      null
    return {
      bot: saved.name,
      worktreeId,
      ...(chatId === undefined ? {} : { previousChatId }),
      chatId: choice,
      active: choice !== null && available.has(choice)
    }
  }
})

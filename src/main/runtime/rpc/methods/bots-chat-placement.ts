import { BOT_CHAT_ID_PREFIX } from '../../../../shared/bots/bot-chat-row'
import { BotChatPlace } from '../../../../shared/rpc-contract/bots-params'
import { readSharedBotChatTreeParts } from '../../../bots/bot-chat-tree-shared'
import { LOOK_AROUND_REFUSAL } from '../../../bots/bot-look-around-policy'
import { botChatTreeForViewer } from '../../../bots/bot-chat-tree-viewer'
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
    const store = runtime.requireStore()
    const instanceOf = (id: string) => store.getWorktreeMeta(id)?.instanceId
    let placements = bot.workspaceChatPlacements ?? {}
    const parts = await readSharedBotChatTreeParts(
      runtime,
      { botId: bot.id },
      Object.keys(placements).length > 0 ? { placements, instanceOf } : undefined
    )
    const instanceId = parts.handedWorkspaces.has(worktreeId) && instanceOf(worktreeId)
    if (!instanceId) {
      throw new InvalidArgumentError('Expected a worktree already handed to this bot on its host.')
    }
    const owner = botChatTreeForViewer(parts.tree, { person: 'owner', bot }, { page: false })
    const available = availablePlacementChats(owner.chats)
    let previousChatId: string | null = null
    if (chatId !== undefined) {
      const raw = chatId.trim()
      const target =
        raw === 'auto'
          ? null
          : parts.rootOf(
              raw.startsWith(BOT_CHAT_ID_PREFIX) ? raw.slice(BOT_CHAT_ID_PREFIX.length) : raw
            )
      if (target !== null && !available.has(target)) {
        throw new InvalidArgumentError('Choose a visible open chat of this bot.')
      }
      const saved = await runtime.bots.update(bot.id, (current) => {
        previousChatId = current.workspaceChatPlacements?.[instanceId] ?? null
        return editWorkspaceChatPlacement(current, instanceId, target)
      })
      placements = saved.workspaceChatPlacements ?? {}
    }
    const choice = placements[instanceId] ?? null
    return {
      bot: bot.name,
      worktreeId,
      ...(chatId === undefined ? {} : { previousChatId }),
      chatId: choice,
      active: choice !== null && available.has(choice)
    }
  }
})

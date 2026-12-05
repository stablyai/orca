import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { openBotHomeTab } from '@/lib/bot-catalog'
import { useAppStore } from '@/store'
import { BOTS_GROUP_KEY } from '../../../../shared/sidebar-list/sections/group-keys'
import { botHomeMode, type Bot } from '../../../../shared/bot-types'
import { proposalCreateParams, type BotProposal } from '../../../../shared/bots/bot-proposal'
import type { BotCreateParams } from '../../../../shared/rpc-contract/bots-params'
import type { BotAgentSetup } from './BotAgentLaunchPicker'
import type { NewBotPicture } from './use-new-bot-picture'

export function newBotCreateParams({
  name,
  proposal,
  here,
  setup,
  templatePackages,
  skills,
  templateNameShown,
  picture,
  takingOver
}: {
  name: string
  proposal: BotProposal | null
  here: boolean
  setup: BotAgentSetup
  templatePackages: boolean
  skills: readonly string[]
  templateNameShown?: string
  picture: Pick<NewBotPicture, 'avatar' | 'avatarColor' | 'avatarOutfit'>
  takingOver?: true
}): BotCreateParams {
  const homeMode = botHomeMode(setup)
  return {
    ...(proposal
      ? proposalCreateParams(here ? proposal : { ...proposal, worktrees: undefined }, setup.agent, {
          templatePackages,
          skills,
          templateNameShown,
          homeMode,
          launch: setup.launch,
          permissionMode: setup.permissionMode
        })
      : { name }),
    ...setup,
    homeMode,
    avatar: picture.avatar,
    avatarColor: picture.avatarColor,
    avatarOutfit: picture.avatarOutfit,
    ...(takingOver ? { takingOver } : {})
  }
}

/** Opens a bot just created and shows its row; false, with a toast, when its page could not open yet. */
export async function openCreatedBot(
  bot: Bot,
  reveal?: () => Promise<boolean>,
  options?: { kickoffPrompt?: string }
): Promise<boolean> {
  const openHome =
    reveal ??
    (() =>
      openBotHomeTab(
        bot,
        options?.kickoffPrompt ? { kickoffPrompt: options.kickoffPrompt } : undefined
      ))
  const opened = await openHome().catch(() => false)
  if (opened) {
    // The new bot's row must be visible, from any entry point.
    const { collapsedGroups, toggleCollapsedGroup } = useAppStore.getState()
    if (collapsedGroups.has(BOTS_GROUP_KEY)) {
      toggleCollapsedGroup(BOTS_GROUP_KEY)
    }
  } else {
    toast.error(
      translate('bots.new.openFailed', '{{name}} was created but could not open yet.', {
        name: bot.name
      })
    )
  }
  return opened
}

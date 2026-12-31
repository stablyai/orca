import { useRef } from 'react'
import { AtSign, Users } from 'lucide-react-native'
import { botErrorText } from './core/bot-failure-message'
import { MobileBotAvatar } from './avatars/MobileBotAvatar'
import { mobileBotAvatarSource } from './host-bot-row-facts'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { ActionSheetModal } from '../components/sheets/ActionSheetModal'
import { botGroupRoom, type BotGroup } from '#shared/bots/groups/bot-group'
import { structuralValuesEqual } from '#shared/collections/structural-value-equality'
import type { BotGroupTranscriptAction } from '#shared/bots/groups/bot-group-transcript'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { groupUpdate } from './bot-group-operations'
import type { PhoneBot } from './core/host-bots-operations'

/** Who answers the owner's posts: one member, all of them, or only who's mentioned. */
export function MobileBotGroupRepliesSheet({
  visible,
  group,
  threadId,
  bots,
  client,
  apply,
  onError,
  onClose
}: {
  visible: boolean
  group: BotGroup
  /** The room the sheet opened in, whose members the saved group is read for. */
  threadId: string | undefined
  bots: readonly PhoneBot[]
  client: RpcClient
  apply: (action: BotGroupTranscriptAction) => void
  onError: (message: string) => void
  onClose: () => void
}) {
  const t = useMobileTranslation()
  const defaultId = group.replyMode.kind === 'bot' ? group.replyMode.botId : null
  // Picks save in turn, each on what the computer made of the last; the newest stays drawn meanwhile.
  const picks = useRef<{ saved: BotGroup; left: number; done: Promise<void> }>(undefined)
  const choose = (replyMode: BotGroup['replyMode']) => {
    if (structuralValuesEqual(replyMode, group.replyMode)) {
      return
    }
    const show = (shown: BotGroup) => apply({ kind: 'group', group: shown })
    const run = (picks.current ??= { saved: group, left: 0, done: Promise.resolve() })
    show({ ...group, replyMode })
    run.left += 1
    run.done = run.done.then(async () => {
      try {
        const result = groupUpdate.interpret(
          await groupUpdate.request(client, {
            groupId: group.id,
            revision: run.saved.revision,
            replyMode
          })
        )
        run.saved = botGroupRoom(result.group, threadId)
      } catch (error) {
        onError(botErrorText(error))
      }
      run.left -= 1
      if (run.left === 0) {
        picks.current = undefined
        show(run.saved)
      }
    })
  }
  return (
    <ActionSheetModal
      visible={visible}
      title={t('bots.groups.whoAnswers', 'Who answers your messages')}
      actions={[
        ...bots
          .filter((bot) => group.members.some((member) => member.botId === bot.id))
          .map((bot) => ({
            label: bot.name,
            renderIcon: () => <MobileBotAvatar avatar={mobileBotAvatarSource(bot)} size={20} />,
            checked: defaultId === bot.id,
            onPress: () => choose({ kind: 'bot', botId: bot.id })
          })),
        {
          label: t('bots.groups.allBots', 'All bots'),
          icon: Users,
          checked: group.replyMode.kind === 'all',
          onPress: () => choose({ kind: 'all' })
        },
        {
          label: t('bots.groups.onlyWhenMentioned', 'Only when mentioned'),
          icon: AtSign,
          checked: group.replyMode.kind === 'mentions',
          onPress: () => choose({ kind: 'mentions' })
        }
      ]}
      onClose={onClose}
    />
  )
}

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
  // Picks save in turn, each on what the computer made of the last.
  const saving = useRef<Promise<BotGroup>>(undefined)
  const choose = (replyMode: BotGroup['replyMode']) => {
    if (structuralValuesEqual(replyMode, group.replyMode)) {
      return
    }
    apply({ kind: 'group', group: { ...group, replyMode } })
    const save = (saving.current ?? Promise.resolve(group))
      .catch(() => group)
      .then(async ({ revision }) => {
        const result = groupUpdate.interpret(
          await groupUpdate.request(client, {
            groupId: group.id,
            revision: Math.max(revision, group.revision),
            replyMode
          })
        )
        return result.group
      })
    saving.current = save
    save
      .then((saved) => apply({ kind: 'group', group: botGroupRoom(saved, threadId) }))
      .catch((error: unknown) => {
        apply({ kind: 'group', group })
        onError(botErrorText(error))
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

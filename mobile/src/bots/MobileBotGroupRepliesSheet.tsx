import { useLayoutEffect, useRef } from 'react'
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
  /** The room whose Replies setting this changes. */
  threadId: string | undefined
  bots: readonly PhoneBot[]
  client: RpcClient
  apply: (action: BotGroupTranscriptAction) => void
  onError: (message: string) => void
  onClose: () => void
}) {
  const t = useMobileTranslation()
  const defaultId = group.replyMode.kind === 'bot' ? group.replyMode.botId : null
  // The room on screen when a save ends, which can be another of the group's by then.
  const shown = useRef({ group, apply })
  useLayoutEffect(() => {
    shown.current = { group, apply }
  })
  // Picks save in turn, each on what the computer made of the last; the newest stays drawn meanwhile.
  const picks = useRef<{
    newest: BotGroup['replyMode']
    saved: Pick<BotGroup, 'replyMode' | 'revision'>
    left: number
    done: Promise<void>
  }>(undefined)
  const choose = (replyMode: BotGroup['replyMode']) => {
    if (structuralValuesEqual(replyMode, picks.current?.newest ?? group.replyMode)) {
      return
    }
    const { revision } = group
    const run = (picks.current ??= {
      newest: replyMode,
      saved: { replyMode: group.replyMode, revision },
      left: 0,
      done: Promise.resolve()
    })
    run.newest = replyMode
    run.left += 1
    apply({ kind: 'group', group: { ...group, replyMode } })
    run.done = run.done.then(async () => {
      try {
        const result = groupUpdate.interpret(
          await groupUpdate.request(client, {
            groupId: group.id,
            revision: Math.max(revision, run.saved.revision),
            ...(threadId ? { threadId } : {}),
            replyMode
          })
        )
        run.saved = botGroupRoom(result.group, threadId)
      } catch (error) {
        onError(botErrorText(error))
      }
      run.left -= 1
      if (run.left > 0) {
        return
      }
      picks.current = undefined
      const { group: now, apply: show } = shown.current
      // A later read already says how the group stands.
      if (now.revision <= run.saved.revision) {
        show({
          kind: 'group',
          group: { ...now, replyMode: run.saved.replyMode, revision: run.saved.revision }
        })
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

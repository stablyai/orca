import { ICON_STROKE } from '../../ui/icon'
import { useState } from 'react'
import { Plus } from 'lucide-react-native'
import { BOT_TAKE_OVER_GOAL_MAX } from '../../../../src/shared/bots/bot-take-over'
import { sortBotsBySidebarOrder, type BotHomeOwner } from '../../../../src/shared/bots/bot-homes'
import { MessageBox } from '../../components/composer-input/MessageBox'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { Button } from '../../ui/components/Button'
import { ListRow, ListRowSeparatorContext } from '../../ui/components/ListRow'
import { Text } from '../../ui/components/Text'
import { ScrollView, View } from '../../ui/primitives'
import { useUiColors } from '../../ui/theme/use-ui-colors'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import { getWorktreeRowIdentity } from '../../worktree/row-presentation/worktree-host-row-identity'
import { MobileBotAvatar } from '../../bots/MobileBotAvatar'
import { mobileBotAvatarSource } from '../../bots/host-bot-row-facts'
import type { ListedHostBots } from '../../bots/host-bot-listing'
import type { ListedBot } from '../../bots/host-bots-operations'
import { useBotPurposes } from '../../bots/use-bot-purposes'
import {
  handToBotFailureLine,
  handToBotName,
  handToBotOwner,
  handWorkspaceToBot
} from './hand-to-bot-operations'

/** Where the picker picks up again: after New bot…, with the goal kept, and the made bot picked when
 *  its hand-over failed. */
export type HandToBotSeed = {
  goal: string
  /** A bot made here for this workspace: it is picked, and a retry tells it in its Home. */
  made?: { bot: ListedBot; failure: string }
}

// The host sends each bot's sidebar order loosely, so the desktop's order applies here too.
type SortableBot = ListedBot & Pick<BotHomeOwner, 'sidebarOrder' | 'createdAt'>

// Swapped into the workspace menu's open drawer, as the desktop's Hand to bot… dialog.
export function WorkspaceHandToBotSheet({
  row,
  rows,
  listing,
  client,
  seed,
  onBusy,
  onNewBot,
  onHandedOver,
  onClose
}: {
  row: Worktree
  rows: readonly Worktree[]
  listing: ListedHostBots
  client: RpcClient
  seed: HandToBotSeed | null
  onBusy: (busy: boolean) => void
  onNewBot: (goal: string) => void
  onHandedOver: (bot: ListedBot, sessionId: string) => void
  onClose: () => void
}) {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const made = seed?.made?.bot
  const [goal, setGoal] = useState(seed?.goal ?? '')
  const [pickedId, setPickedId] = useState<string | null>(made?.id ?? null)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | null>(seed?.made?.failure ?? null)
  const purposes = useBotPurposes(client)
  // A bot just made may not be listed yet.
  const bots = sortBotsBySidebarOrder<SortableBot>(
    made && !listing.bots.some((bot) => bot.id === made.id) ? [made, ...listing.bots] : listing.bots
  )
  // Its placement as last read, so the owner and a put-back follow a move made since the menu opened.
  const current =
    rows.find((entry) => getWorktreeRowIdentity(entry) === getWorktreeRowIdentity(row)) ?? row
  const owner = handToBotOwner(current, rows, bots)
  const picked = bots.find((bot) => bot.id === pickedId) ?? null
  const name = handToBotName(row)
  const count = row.agents?.length ?? 0

  const handOver = async () => {
    if (!picked || busy) {
      return
    }
    // A bot made here hears of it in its Home, as on the first try.
    const chat = picked.id === made?.id ? 'home' : 'new'
    setBusy(true)
    onBusy(true)
    setFailure(null)
    const outcome = await handWorkspaceToBot({ client, row: current, bot: picked, chat, goal })
    setBusy(false)
    onBusy(false)
    if (outcome.ok) {
      onHandedOver(picked, outcome.sessionId)
      return
    }
    setFailure(handToBotFailureLine(outcome, name, picked.name))
  }

  return (
    <View>
      <SheetHeader
        titleAboveActions
        title={t('bots.handToBot.title', 'Hand {{name}} to a bot', { name })}
        subtitle={
          count === 0
            ? t('bots.handToBot.noAgents', 'It has no agents running.')
            : count === 1
              ? t('bots.handToBot.oneAgent', 'Its agent keeps running and works for the bot.')
              : t('bots.handToBot.agents', 'Its {{n}} agents keep running and work for the bot.', {
                  n: count
                })
        }
        leading={{ label: t('common.cancel', 'Cancel'), onPress: onClose, disabled: busy }}
      />
      <ScrollView className="max-h-[300px]">
        <View className="overflow-hidden rounded-lg bg-card">
          <ListRowSeparatorContext value={bots.length > 0}>
            <ListRow
              title={t('bots.handToBot.newBot', 'New bot…')}
              subtitle={t('bots.handToBot.newBotNote', 'Set one up for this workspace')}
              leading={{
                kind: 'custom',
                width: 40,
                node: (
                  <View className="size-10 items-center justify-center rounded-md border border-dashed border-input">
                    <Plus strokeWidth={ICON_STROKE} size={20} color={colors.mutedForeground} />
                  </View>
                )
              }}
              disabled={busy}
              onPress={() => onNewBot(goal)}
            />
          </ListRowSeparatorContext>
          {bots.map((bot, index) => {
            const has = owner?.id === bot.id
            return (
              <ListRowSeparatorContext key={bot.id} value={index < bots.length - 1}>
                <ListRow
                  title={bot.name}
                  subtitle={purposes.get(bot.id)}
                  leading={{
                    kind: 'custom',
                    width: 40,
                    node: <MobileBotAvatar avatar={mobileBotAvatarSource(bot)} size={40} />
                  }}
                  value={has ? t('bots.handToBot.hasIt', 'Has it now') : undefined}
                  selected={bot.id === pickedId}
                  role="radio"
                  disabled={has || busy}
                  onPress={() => setPickedId(bot.id)}
                />
              </ListRowSeparatorContext>
            )
          })}
        </View>
      </ScrollView>
      <View className="px-4 pt-6 pb-2">
        <Text variant="footnote" tone="muted" accessibilityRole="header">
          {`${t('bots.handToBot.goal', 'What should it do with this?')} ${t('bots.handToBot.optional', '(optional)')}`}
        </Text>
      </View>
      <MessageBox
        value={goal}
        onChangeText={setGoal}
        maxLength={BOT_TAKE_OVER_GOAL_MAX}
        autoComplete="off"
        placeholder={t('bots.handToBot.goalPlaceholder', 'e.g. get it merged by Friday')}
        editable={!busy}
      />
      {owner && picked ? (
        <Text variant="footnote" tone="muted" className="mt-3 px-4">
          {t(
            'bots.handToBot.moveNote',
            '{{owner}} has this workspace now. Handing it over moves it, and its agents, to {{bot}}.',
            { owner: owner.name, bot: picked.name }
          )}
        </Text>
      ) : null}
      {failure ? (
        <Text variant="footnote" tone="danger" accessibilityRole="alert" className="mt-3 px-4">
          {failure}
        </Text>
      ) : null}
      <View className="mt-6">
        <Button
          size="lg"
          label={
            owner && picked
              ? t('bots.handToBot.moveTo', 'Move to {{bot}}', { bot: picked.name })
              : t('bots.handToBot.handOver', 'Hand over')
          }
          loading={busy}
          disabled={!picked}
          onPress={() => void handOver()}
        />
      </View>
    </View>
  )
}

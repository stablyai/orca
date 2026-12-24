import { Pencil } from 'lucide-react-native'
import { Text, View } from 'react-native'
import type { ExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import type { Bot } from '../../../../src/shared/bot-types'
import type { BotChatTreeWorker } from '../../../../src/shared/bots/bot-chat-tree'
import { botItemAssignee, type BotItem } from '../../../../src/shared/bots/bot-items'
import { NavBarButton } from '../../components/nav-bar/NavBarButton'
import { ListRow } from '../../components/list/ListRow'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { radii, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { MobileBotAvatar } from '../MobileBotAvatar'
import { mobileBotAvatarSource } from '../host-bot-row-facts'
import type { PhoneBot } from '../host-bots-operations'
import type { MobileBotTarget } from '../tasks/all-mobile-bot-targets'
import { MobileBotItemEditSheet } from './MobileBotItemEditSheet'
import { MobileBotItemReassignSheet } from './MobileBotItemReassignSheet'
import type { OpenBotItemFileOptions } from './bot-item-file-open'
import type { BotItemSheet } from './MobileBotItemSheets'
import type { PhoneBotItemStepper } from './use-phone-bot-item-walk'

export type MobileBotItemPageProps = {
  client: RpcClient | null
  /** The paired and execution host the item lives on; two hosts can hold the same bot and item ids. */
  hostKey: string
  /** That host's id, which the bot folder's file and skill reads go through. */
  hostId: string
  executionHost?: ExecutionHostId
  bot: Pick<
    PhoneBot,
    'id' | 'name' | 'folderWorkspaceId' | 'agent' | 'avatar' | 'avatarColor' | 'avatarOutfit'
  > &
    Pick<Bot, 'shareViewer'>
  uid: string
  /** Up and down through the list the item opened from; null when it opened from elsewhere. */
  stepper: PhoneBotItemStepper | null
  showToast: (message: string) => void
  reads: number
  online: boolean
  hostName: string
  direct?: boolean
  onBack: () => void
  setSheet: (sheet: BotItemSheet) => void
  onOpenChat: (item: BotItem, chatId?: string) => void
  onOpenWorker: (worker: BotChatTreeWorker) => void
  onOpenFile: (path: string, options?: OpenBotItemFileOptions) => void
  /** The docked box's height, so a toast sits just above it. */
  onCommentBoxHeight: (height: number) => void
  /** Show the machine name beside the assigned bot (multi-machine Tasks view). */
  showMachineBadge?: boolean
  /** All bots across all machines for same-host reassign and cross-host move. */
  allBotTargets?: readonly MobileBotTarget[]
  /** Called after an inline edit or reassign succeeds so parent lists refresh. */
  onItemMutated?: () => void
  /** Called after a cross-machine move creates the replacement item on another host. */
  onItemMovedAcrossHosts?: (createdItem: BotItem, target: MobileBotTarget) => void
}

type BotLike = Pick<
  PhoneBot,
  'id' | 'name' | 'folderWorkspaceId' | 'agent' | 'avatar' | 'avatarColor' | 'avatarOutfit'
>

export function MobileBotItemEditButton({ onPress }: { onPress: () => void }) {
  const t = useMobileTranslation()
  return (
    <NavBarButton
      icon={Pencil}
      accessibilityLabel={t('bots.items.edit.title', 'Edit task')}
      onPress={onPress}
    />
  )
}

export function MobileBotItemAssigneeRow({
  item,
  bot,
  hostName,
  showMachineBadge,
  canPick,
  disabled,
  onPress
}: {
  item: BotItem
  bot: BotLike
  hostName: string
  showMachineBadge: boolean
  canPick: boolean
  disabled: boolean
  onPress: () => void
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const assignee = botItemAssignee(item)
  const assignedToOwner = assignee.kind === 'owner'
  return (
    <ListRow
      testID="bot-item-assignee-row"
      title={t('bots.items.field.assignedTo', 'Assigned to')}
      accessory={
        <View style={styles.value}>
          {!assignedToOwner ? (
            <MobileBotAvatar avatar={mobileBotAvatarSource(bot)} size={16} />
          ) : null}
          <Text style={styles.valueText} numberOfLines={1}>
            {assignedToOwner ? t('bots.items.assignee.you', 'You') : (item.owner.name ?? bot.name)}
          </Text>
          {showMachineBadge ? (
            <View style={styles.machineBadge}>
              <Text style={styles.machineBadgeText} numberOfLines={1}>
                {hostName}
              </Text>
            </View>
          ) : null}
        </View>
      }
      picker={canPick}
      disabled={disabled}
      onPress={canPick ? onPress : undefined}
    />
  )
}

export function MobileBotItemOwnerSheets({
  item,
  bot,
  hostKey,
  hostName,
  client,
  allBotTargets,
  canSameHostReassign,
  editOpen,
  reassignOpen,
  onCloseEdit,
  onCloseReassign,
  onMutated,
  onEditConflict,
  onMovedAcrossHosts,
  showToast
}: {
  item: BotItem
  bot: BotLike
  hostKey: string
  hostName: string
  client: RpcClient | null
  allBotTargets: readonly MobileBotTarget[]
  canSameHostReassign: boolean
  editOpen: boolean
  reassignOpen: boolean
  onCloseEdit: () => void
  onCloseReassign: () => void
  onMutated: () => void
  onEditConflict: () => void
  onMovedAcrossHosts?: (createdItem: BotItem, target: MobileBotTarget) => void
  showToast: (message: string) => void
}): React.JSX.Element {
  return (
    <>
      <MobileBotItemEditSheet
        visible={editOpen}
        item={item}
        botId={bot.id}
        client={client}
        hostName={hostName}
        onClose={onCloseEdit}
        onSaved={onMutated}
        onConflict={onEditConflict}
        showToast={showToast}
      />
      {allBotTargets.length > 0 ? (
        <MobileBotItemReassignSheet
          visible={reassignOpen}
          item={item}
          sourceHostKey={hostKey}
          sourceHostName={hostName}
          sourceBotId={bot.id}
          sourceBotName={item.owner.name ?? bot.name}
          sourceClient={client}
          allBotTargets={allBotTargets}
          canSameHostReassign={canSameHostReassign}
          onClose={onCloseReassign}
          onReassigned={onMutated}
          onMovedAcrossHosts={onMovedAcrossHosts}
          showToast={showToast}
        />
      ) : null}
    </>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  value: { flexDirection: 'row', alignItems: 'center', gap: spacing.xsm, maxWidth: 220 },
  valueText: { ...type.rowValue, color: colors.textSecondary, flexShrink: 1 },
  machineBadge: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: radii.mark,
    backgroundColor: colors.bgRaised
  },
  machineBadgeText: { ...type.footnote, color: colors.textMuted, maxWidth: 88 }
}))

import { useMemo, useState } from 'react'
import { ScrollView, View } from 'react-native'
import { ArrowRightLeft, Check, WifiOff } from 'lucide-react-native'
import { BOTS_ITEM_CANCEL_NO_REASON_CAPABILITY } from '../../../../src/shared/bot-runtime-capabilities'
import { botItemAssignee, type BotItem } from '../../../../src/shared/bots/bot-items'
import { BottomDrawer } from '../../components/bottom-drawer/BottomDrawer'
import { ListGroup, ListRow, SectionHeader } from '../../components/list/ListGroup'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { ConfirmModal } from '../../components/sheets/ConfirmModal'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { triggerError, triggerSuccess } from '../../platform/haptics/haptics'
import { spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { useRouteCapability } from '../../worktree/execution-hosts/use-route-capability'
import { MobileBotAvatar } from '../MobileBotAvatar'
import { mobileBotAvatarSource } from '../host-bot-row-facts'
import type { MobileBotTarget } from '../tasks/all-mobile-bot-targets'
import { moveBotItemAcrossHosts, reassignOwnerBotItem } from './bot-item-owner-writes'

/**
 * Reassigns an open item to another bot:
 * - Same machine: atomic `bots.items.owner.reassign`
 * - Another machine: copy-and-close handoff (`Move to <Machine>`) with a 1-line confirmation.
 */
export function MobileBotItemReassignSheet({
  visible,
  item,
  sourceHostKey,
  sourceHostName,
  sourceBotId,
  sourceBotName,
  sourceClient,
  allBotTargets,
  canSameHostReassign,
  onClose,
  onReassigned,
  onMovedAcrossHosts,
  showToast
}: {
  visible: boolean
  item: BotItem | null
  sourceHostKey: string
  sourceHostName: string
  sourceBotId: string
  sourceBotName: string
  sourceClient: RpcClient | null
  allBotTargets: readonly MobileBotTarget[]
  canSameHostReassign: boolean
  onClose: () => void
  onReassigned: () => void
  onMovedAcrossHosts?: (createdItem: BotItem, target: MobileBotTarget) => void
  showToast: (message: string) => void
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const cancelTakesNoReason = useRouteCapability(BOTS_ITEM_CANCEL_NO_REASON_CAPABILITY)
  const [busy, setBusy] = useState(false)
  const [pendingMove, setPendingMove] = useState<MobileBotTarget | null>(null)

  const { sameMachine, otherMachines } = useMemo(() => {
    const same: MobileBotTarget[] = []
    const otherMap = new Map<string, { hostName: string; targets: MobileBotTarget[] }>()
    for (const target of allBotTargets) {
      if (target.hostKey === sourceHostKey) {
        same.push(target)
      } else {
        const existing = otherMap.get(target.hostKey)
        if (existing) {
          existing.targets.push(target)
        } else {
          otherMap.set(target.hostKey, { hostName: target.hostName, targets: [target] })
        }
      }
    }
    return { sameMachine: same, otherMachines: [...otherMap.values()] }
  }, [allBotTargets, sourceHostKey])

  const assignee = item ? botItemAssignee(item) : null
  const currentAssigneeBotId = assignee?.kind === 'bot' ? assignee.botId : null

  const handleSameMachinePick = async (target: MobileBotTarget): Promise<void> => {
    if (!item || !sourceClient || busy || target.bot.id === currentAssigneeBotId) {
      return
    }
    setBusy(true)
    const outcome = await reassignOwnerBotItem(sourceClient, {
      botId: sourceBotId,
      item: item.uid,
      to: { kind: 'bot', botId: target.bot.id }
    })
    setBusy(false)
    if (outcome.kind === 'done') {
      triggerSuccess()
      showToast(
        t('bots.items.toast.reassigned', 'Reassigned #{{number}} to {{bot}}', {
          number: item.number,
          bot: target.bot.name
        })
      )
      onReassigned()
      onClose()
      return
    }
    triggerError()
    showToast(
      outcome.kind === 'refused'
        ? outcome.message
        : t('bots.items.toast.reassignFailed', 'Couldn’t reassign #{{number}}', {
            number: item.number
          })
    )
  }

  const handleConfirmCrossHostMove = async (): Promise<void> => {
    const target = pendingMove
    setPendingMove(null)
    if (!item || !sourceClient || !target?.client || busy) {
      return
    }
    setBusy(true)
    const outcome = await moveBotItemAcrossHosts({
      sourceClient,
      targetClient: target.client,
      item,
      sourceBotName,
      sourceHostLabel: sourceHostName,
      targetBotId: target.bot.id,
      targetBotName: target.bot.name,
      targetHostLabel: target.hostName,
      cancelTakesNoReason
    })
    setBusy(false)
    if (outcome.kind === 'done') {
      triggerSuccess()
      showToast(
        outcome.sourceCanceled
          ? t('bots.items.toast.movedAcrossHosts', 'Moved to {{bot}} on {{host}} (#{{number}})', {
              bot: target.bot.name,
              host: target.hostName,
              number: outcome.createdItem.number
            })
          : t(
              'bots.items.toast.movedPartial',
              'Created #{{number}} on {{host}}, but couldn’t cancel the original.',
              {
                number: outcome.createdItem.number,
                host: target.hostName
              }
            )
      )
      onReassigned()
      onMovedAcrossHosts?.(outcome.createdItem, target)
      onClose()
      return
    }
    triggerError()
    showToast(outcome.message)
  }

  return (
    <>
      <BottomDrawer visible={visible} onClose={onClose} dismissible={!busy}>
        <SheetHeader title={t('bots.items.reassign.title', 'Reassign task')} onClose={onClose} />
        <ScrollView
          style={styles.scroll}
          contentContainerStyle={styles.content}
          showsVerticalScrollIndicator={false}
        >
          {sameMachine.length > 0 ? (
            <View style={styles.section}>
              <SectionHeader title={sourceHostName} />
              <ListGroup>
                {sameMachine.map((target) => {
                  const isCurrent = target.bot.id === currentAssigneeBotId
                  return (
                    <ListRow
                      key={target.key}
                      testID={`reassign-same-host-${target.bot.id}`}
                      title={target.bot.name}
                      disabled={busy || isCurrent || !canSameHostReassign}
                      leading={
                        <MobileBotAvatar avatar={mobileBotAvatarSource(target.bot)} size={26} />
                      }
                      accessory={
                        isCurrent ? (
                          <Check size={16} color={colors.accentBlue} strokeWidth={2.5} />
                        ) : undefined
                      }
                      onPress={() => void handleSameMachinePick(target)}
                    />
                  )
                })}
              </ListGroup>
            </View>
          ) : null}

          {otherMachines.map((group) => (
            <View key={group.hostName} style={styles.section}>
              <SectionHeader
                title={t('bots.items.reassign.moveToHost', 'Move to {{host}}', {
                  host: group.hostName
                })}
              />
              <ListGroup>
                {group.targets.map((target) => (
                  <ListRow
                    key={target.key}
                    testID={`reassign-cross-host-${target.bot.id}`}
                    title={target.bot.name}
                    subtitle={
                      target.online
                        ? t('bots.items.reassign.copyAndCloseHint', 'Move to {{host}}', {
                            host: target.hostName
                          })
                        : t('bots.tasks.offline', 'Offline')
                    }
                    disabled={busy || !target.online || !target.client}
                    leading={
                      <MobileBotAvatar avatar={mobileBotAvatarSource(target.bot)} size={26} />
                    }
                    accessory={
                      target.online ? (
                        <ArrowRightLeft size={15} color={colors.textMuted} />
                      ) : (
                        <WifiOff size={15} color={colors.textMuted} />
                      )
                    }
                    onPress={() => setPendingMove(target)}
                  />
                ))}
              </ListGroup>
            </View>
          ))}
        </ScrollView>
      </BottomDrawer>

      <ConfirmModal
        visible={pendingMove !== null && item !== null}
        title={
          pendingMove && item
            ? t('bots.items.reassign.moveConfirmTitle', 'Move #{{number}} to {{host}}?', {
                number: item.number,
                host: pendingMove.hostName
              })
            : ''
        }
        message={
          pendingMove && item
            ? t(
                'bots.items.reassign.moveConfirmBody',
                'Creates a new task for {{bot}} on {{host}} and cancels #{{number}} on {{source}}.',
                {
                  bot: pendingMove.bot.name,
                  host: pendingMove.hostName,
                  number: item.number,
                  source: sourceHostName
                }
              )
            : ''
        }
        cancelLabel={t('common.cancel', 'Cancel')}
        confirmLabel={
          pendingMove
            ? t('bots.items.reassign.moveConfirmAction', 'Move to {{host}}', {
                host: pendingMove.hostName
              })
            : ''
        }
        onConfirm={() => void handleConfirmCrossHostMove()}
        onCancel={() => setPendingMove(null)}
      />
    </>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  scroll: { maxHeight: 420 },
  content: {
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.xl,
    gap: spacing.md
  },
  section: { gap: spacing.xs },
  hint: { ...type.footnote, color: colors.textMuted }
}))

import { useRef, useState } from 'react'
import { View, type HostInstance } from 'react-native'
import { GitBranch } from 'lucide-react-native'
import { taskItemSendTarget } from '../../bots/send-to-bot/send-task-target'
import { useSendToBotAction } from '../../bots/send-to-bot/use-send-to-bot-action'
import type { SendTaskToBot } from '../../bots/send-to-bot/use-send-task-to-bot'
import { MobilePendingButton } from '../../components/controls/MobilePendingButton'
import { PullDownMenu } from '../../components/nav-bar/PullDownMenu'
import { RailMainAction } from '../../components/nav-bar/RailMainAction'
import {
  SheetPrimaryButton,
  sheetPrimaryButtonStylesSheet
} from '../../components/sheets/SheetPrimaryButton'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useNavRail } from '../../layout/nav-rail'
import { spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import type { ActionableTaskItem } from '../mobile-tasks-project-workspace-types'
import type { ConnectionPresentationModel } from '../screen-state/use-mobile-tasks-connection-presentation'
import type { StartWorkspaceActions } from '../workspace-creation/use-workspace-creation'
import { taskStatusLabel } from './mobile-tasks-item-mapping'

/** One row of the bar's buttons, until they are measured: words that don't fit beside each other stack. */
export const BAR_BUTTONS_HEIGHT = 48

/** What stands under the page's scroll; nothing where Start workspace is in the side strip. */
export function useStartWorkspaceBarHeight(bottomInset: number, buttonsHeight: number): number {
  return useNavRail() ? 0 : spacing.sm + buttonsHeight + Math.max(bottomInset, spacing.md)
}

/** Start or Open workspace, beside Send to bot at the foot of the page, or last in the side strip with it in a menu. */
export function StartWorkspaceBar({
  model,
  workspaceCreation,
  item,
  sendToBot,
  onButtonsHeight
}: {
  model: ConnectionPresentationModel
  workspaceCreation: StartWorkspaceActions
  item: ActionableTaskItem
  sendToBot: SendTaskToBot
  onButtonsHeight: (height: number) => void
}) {
  const styles = useThemedStyles(stylesSheet)
  const primaryStyles = useThemedStyles(sheetPrimaryButtonStylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const { insets } = model
  const { creatingKey, startWorkspaceFor } = workspaceCreation
  const workspace = model.workspaceFor(item)
  const inset = { paddingBottom: Math.max(insets.bottom, spacing.md) }
  const send = () => sendToBot.open(taskItemSendTarget(item))
  const sendAction = useSendToBotAction(send)
  const anchor = useRef<HostInstance>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const start = {
    label: workspace
      ? t('tasks.itemActions.openWorkspace', 'Open workspace')
      : t('tasks.itemActions.startWorkspace', 'Start workspace'),
    icon: GitBranch,
    busy: creatingKey === item.key,
    disabled:
      !workspace && !(model.workspacesRead && model.taskUiReady && taskStatusLabel(item, t)),
    onPress: () => (workspace ? model.openTaskWorkspace(workspace) : startWorkspaceFor(item))
  }
  if (useNavRail()) {
    return (
      <>
        <RailMainAction
          ref={anchor}
          {...start}
          {...(sendToBot.offered && {
            accessibilityHint: t('bots.sendTask.moreWorkspaceActions', 'More workspace actions'),
            onLongPress: () => setMenuOpen(true)
          })}
        />
        <PullDownMenu
          visible={menuOpen}
          anchorRef={anchor}
          groups={[[sendAction]]}
          onClose={() => setMenuOpen(false)}
        />
      </>
    )
  }
  return (
    <View style={[styles.bar, inset]}>
      <View
        style={styles.buttons}
        onLayout={({ nativeEvent }) => onButtonsHeight(nativeEvent.layout.height)}
      >
        {sendToBot.offered ? (
          <View style={styles.half}>
            <MobilePendingButton
              label={t('bots.sendTask.title', 'Send to bot')}
              onPress={send}
              style={[primaryStyles.button, styles.quiet]}
              labelStyle={styles.quietLabel}
              spinnerColor={colors.textSecondary}
              testID="mobile-tasks-send-to-bot"
            />
          </View>
        ) : null}
        <View style={styles.half}>
          <SheetPrimaryButton
            {...start}
            icon={sendToBot.offered ? undefined : start.icon}
            testID="mobile-tasks-start-workspace"
          />
        </View>
      </View>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  bar: { paddingHorizontal: spacing.lg, paddingTop: spacing.sm, backgroundColor: colors.bgBase },
  // wrap-reverse puts Start workspace on top when the two don't fit beside each other.
  buttons: {
    flexDirection: 'row',
    flexWrap: 'wrap-reverse',
    marginHorizontal: -spacing.sm / 2,
    rowGap: spacing.sm
  },
  // The gap is padding, so two exact halves fill a row and a wider label wraps.
  half: { flexGrow: 1, minWidth: '50%', maxWidth: '100%', paddingHorizontal: spacing.sm / 2 },
  quiet: { backgroundColor: colors.cardPillFill },
  quietLabel: { ...type.button, color: colors.textSecondary }
}))

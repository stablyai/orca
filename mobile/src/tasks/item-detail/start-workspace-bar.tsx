import { useRef, useState } from 'react'
import { View, type HostInstance } from 'react-native'
import { GitBranch } from 'lucide-react-native'
import { SendToBotMenuButton, useSendToBotAction } from '../../bots/send-to-bot/SendToBotMenuButton'
import { taskItemSendTarget } from '../../bots/send-to-bot/send-task-target'
import type { SendTaskToBot } from '../../bots/send-to-bot/use-send-task-to-bot'
import { PullDownMenu } from '../../components/nav-bar/PullDownMenu'
import { RailMainAction } from '../../components/nav-bar/RailMainAction'
import { SheetPrimaryButton } from '../../components/sheets/SheetPrimaryButton'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useNavRail } from '../../layout/nav-rail'
import { spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import type { ActionableTaskItem } from '../mobile-tasks-project-workspace-types'
import type { ConnectionPresentationModel } from '../screen-state/use-mobile-tasks-connection-presentation'
import type { StartWorkspaceActions } from '../workspace-creation/use-workspace-creation'
import { taskStatusLabel } from './mobile-tasks-item-mapping'

const BAR_BUTTON_HEIGHT = 48

/** What stands under the page's scroll; nothing where Start workspace is in the side strip. */
export function useStartWorkspaceBarHeight(bottomInset: number): number {
  return useNavRail() ? 0 : spacing.sm + BAR_BUTTON_HEIGHT + Math.max(bottomInset, spacing.md)
}

/** Start or Open workspace, with its attached menu: at the foot of the page, or last in the side strip. */
export function StartWorkspaceBar({
  model,
  workspaceCreation,
  item,
  sendToBot
}: {
  model: ConnectionPresentationModel
  workspaceCreation: StartWorkspaceActions
  item: ActionableTaskItem
  sendToBot: SendTaskToBot
}) {
  const styles = useThemedStyles(stylesSheet)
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
    <View style={[styles.bar, inset, sendToBot.offered && styles.split]}>
      <SheetPrimaryButton
        {...start}
        testID="mobile-tasks-start-workspace"
        attachedEnd={sendToBot.offered}
      />
      {sendToBot.offered ? <SendToBotMenuButton attachedTo="button" onSend={send} /> : null}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  bar: { paddingHorizontal: spacing.lg, paddingTop: spacing.sm, backgroundColor: colors.bgBase },
  split: { flexDirection: 'row' }
}))

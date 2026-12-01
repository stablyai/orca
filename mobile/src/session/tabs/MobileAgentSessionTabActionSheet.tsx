import { MessageSquarePlus } from 'lucide-react-native'
import type { useMobileChatHandoff } from '../native-chat/history/use-mobile-chat-handoff'
import { ActionSheetModal } from '../../components/sheets/ActionSheetModal'
import { MobileForkMarkedName } from '../fork/MobileForkMarkedName'
import { mobileForkAccessibleName } from '../fork/mobile-fork-marked-name'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { mobileSessionTabMenuHeader } from './MobileSessionTabMark'
import { getMobileNativeChatCliForkActions } from '../native-chat/history/mobile-native-chat-cli-fork'
import { useMobileAllowAutoCloseActions, workerSubjectOf } from './mobile-worker-auto-close'
import type { MobileSessionController } from '../use-mobile-session-controller'

/** The long-pressed chat tab's actions: continue in a CLI, Allow Auto-Close on a kept worker, close. */
export function MobileAgentSessionTabActionSheet({
  controller,
  handoff,
  workspaceOnPairedHost
}: {
  controller: MobileSessionController
  handoff: ReturnType<typeof useMobileChatHandoff>
  workspaceOnPairedHost: boolean
}) {
  const t = useMobileTranslation()
  const {
    agentSessionActionTarget: tab,
    setAgentSessionActionTarget,
    closeWithBulkActions
  } = controller
  const dismiss = () => setAgentSessionActionTarget(null)
  const title = tab?.title || t('session.sheets.chat', 'Chat')
  // A fork's sheet names it with its mark, so its actions are not mistaken for the original's.
  const forked = tab?.forked === true
  const workerActions = useMobileAllowAutoCloseActions(
    controller.client,
    workerSubjectOf(tab ?? undefined)
  )
  return (
    <ActionSheetModal
      visible={tab != null}
      {...mobileSessionTabMenuHeader(tab, t)}
      groupDestructive
      title={forked ? <MobileForkMarkedName name={title} /> : title}
      titleAccessibilityLabel={forked ? mobileForkAccessibleName(title, t) : undefined}
      actions={[
        ...(tab && handoff.canHandOffTab(tab)
          ? [
              {
                id: 'handoffChat',
                label: t('agentHistory.handoff.title', 'Hand off to agent'),
                icon: MessageSquarePlus,
                disabled: handoff.busy || controller.connState !== 'connected',
                closeBeforePress: true,
                onPress: () => void handoff.open(tab)
              }
            ]
          : []),
        ...getMobileNativeChatCliForkActions({
          controller,
          tab,
          workspaceOnPairedHost,
          onDismiss: dismiss,
          t
        }),
        ...workerActions,
        ...closeWithBulkActions(tab, dismiss)
      ]}
      onClose={dismiss}
    />
  )
}

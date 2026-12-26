import { useCallback, useEffect, useRef, useState } from 'react'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import { chatPaneKey } from '../../../../src/shared/agent-session/view/chat-pane-address'
import { KeyedBottomDrawer } from '../../components/bottom-drawer/keyed-bottom-drawer'
import { useHostProfile } from '../../host-catalog/use-host-profile'
import { useHostDisplay } from '../../host-descriptors/use-host-display'
import { hostStackRouteHref } from '../../navigation/host-stack-navigation'
import { mobileSessionRouteTarget } from '../../session/mobile-session-route'
import type { ConnectionPresentationModel } from '../../tasks/screen-state/use-mobile-tasks-connection-presentation'
import { TASK_SECONDARY_DRAWER_Z_INDEX } from '../../tasks/task-list/mobile-tasks-options'
import type { PhoneBot } from '../core/host-bots-operations'
import { botHomeWorktreeId } from '../core/host-bots-read'
import type { SendTaskTarget } from './send-task-target'
import { SendTaskToBotSheet } from './SendTaskToBotSheet'
import { canCreateWorkspaceFromProjectRow } from '../../tasks/item-detail/mobile-tasks-item-mapping'
import type { TaskBotHost } from './task-bot-hosts'
import { useTaskBotHosts } from './use-task-bot-hosts'
export type SendTaskToBot = ReturnType<typeof useSendTaskToBot>
export function useSendTaskToBot(model: ConnectionPresentationModel) {
  const { hostId, router, setProjectRowItem, projectRowItem } = model
  const [target, setTarget] = useState<SendTaskTarget | null>(null)
  const [busy, setBusy] = useState(false)
  const hostLabel = useHostDisplay(useHostProfile(hostId)).title
  const eligible = projectRowItem !== null && canCreateWorkspaceFromProjectRow(projectRowItem)
  const presentHosts = target !== null
  const active = presentHosts || model.actionItem !== null || eligible
  const { heading, hostKeys, offered } = useTaskBotHosts(model, { hostLabel, active, presentHosts })
  // A send that lands after Tasks was left must not take over the screen.
  const shown = useRef(false)
  useEffect(() => {
    shown.current = true
    return () => void (shown.current = false)
  }, [])
  const openChat = useCallback(
    (host: TaskBotHost, bot: PhoneBot, sessionId: string) => {
      if (!shown.current) {
        return
      }
      setTarget(null)
      setProjectRowItem(null)
      const route = mobileSessionRouteTarget({
        hostId,
        worktreeId: botHomeWorktreeId(bot),
        name: bot.name,
        paneKey: chatPaneKey(sessionId),
        ...(host.hostId === LOCAL_EXECUTION_HOST_ID ? {} : { executionHost: host.hostId })
      })
      router.push(hostStackRouteHref(route))
    },
    [hostId, router, setProjectRowItem]
  )
  const onClose = useCallback(() => setTarget(null), [])
  const sheet = { heading, hostKeys, busy, setBusy, onSent: openChat, onClose }
  return {
    offered,
    open: (next: SendTaskTarget) => setTarget(next),
    drawer: (
      <KeyedBottomDrawer
        sheet={target}
        sheetKey={() => 'send-to-bot'}
        onClose={sheet.onClose}
        dismissible={!busy}
        zIndex={TASK_SECONDARY_DRAWER_Z_INDEX}
      >
        {(presented) => <SendTaskToBotSheet target={presented} {...sheet} />}
      </KeyedBottomDrawer>
    )
  }
}

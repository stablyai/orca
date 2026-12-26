import { useEffect, useRef, useState, type ReactNode } from 'react'
import { chatPaneKey } from '../../../../src/shared/agent-session/view/chat-pane-address'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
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
import { anyBotCanTakeTask, type TaskBotHost } from './task-bot-hosts'
import { useTaskBotHosts } from './use-task-bot-hosts'

export type SendTaskToBot = {
  /** A bot can take the open task now; without one, every start control stays as it was. */
  offered: boolean
  open: (target: SendTaskTarget) => void
  /** Its sheet, over the task it was opened from, so Cancel shows that task as it was. */
  drawer: ReactNode
}

const TARGET_KEY = 'send-to-bot'
const targetKey = () => TARGET_KEY

export function useSendTaskToBot(model: ConnectionPresentationModel): SendTaskToBot {
  const { hostId, router, setProjectRowItem } = model
  const [target, setTarget] = useState<SendTaskTarget | null>(null)
  const [busy, setBusy] = useState(false)
  const hosts = useTaskBotHosts({
    client: model.desktopClient,
    pairedHostId: hostId,
    connState: model.connState,
    hostCapabilities: model.hostCapabilities,
    hostLabel: useHostDisplay(useHostProfile(hostId)).title,
    active: target !== null || model.actionItem !== null || model.projectRowItem !== null
  })
  // A send that lands after Tasks was left must not take over the screen.
  const shown = useRef(false)
  useEffect(() => {
    shown.current = true
    return () => {
      shown.current = false
    }
  }, [])

  const openChat = (host: TaskBotHost, bot: PhoneBot, sessionId: string) => {
    if (!shown.current) {
      return
    }
    setTarget(null)
    setProjectRowItem(null)
    router.push(
      hostStackRouteHref(
        mobileSessionRouteTarget({
          hostId,
          worktreeId: botHomeWorktreeId(bot),
          name: bot.name,
          paneKey: chatPaneKey(sessionId),
          ...(host.hostId === LOCAL_EXECUTION_HOST_ID ? {} : { executionHost: host.hostId })
        })
      )
    )
  }

  return {
    offered: anyBotCanTakeTask(hosts),
    open: setTarget,
    drawer: (
      <KeyedBottomDrawer
        sheet={target}
        sheetKey={targetKey}
        onClose={() => setTarget(null)}
        dismissible={!busy}
        zIndex={TASK_SECONDARY_DRAWER_Z_INDEX}
      >
        {(presented) => (
          <SendTaskToBotSheet
            target={presented}
            hosts={hosts}
            pairedHostId={hostId}
            busy={busy}
            setBusy={setBusy}
            onSent={openChat}
            onClose={() => setTarget(null)}
          />
        )}
      </KeyedBottomDrawer>
    )
  }
}

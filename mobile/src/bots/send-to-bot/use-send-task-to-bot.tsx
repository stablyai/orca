import { useNavigation } from 'expo-router'
import { type ComponentProps, useCallback, useLayoutEffect, useRef, useState } from 'react'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import { chatPaneKey } from '../../../../src/shared/agent-session/view/chat-pane-address'
import { KeyedBottomDrawer } from '../../components/bottom-drawer/keyed-bottom-drawer'
import { useHostProfile } from '../../host-catalog/use-host-profile'
import { useHostDisplay } from '../../host-descriptors/use-host-display'
import { useRouteShown } from '../../navigation/route-shown'
import { hostStackRouteHref } from '../../navigation/host-stack-navigation'
import { mobileSessionRouteTarget } from '../../session/mobile-session-route'
import type { ProjectRowOwner } from '../../tasks/project-board/project-row-sheet-model'
import type { ConnectionPresentationModel } from '../../tasks/screen-state/use-mobile-tasks-connection-presentation'
import { TASK_SECONDARY_DRAWER_Z_INDEX } from '../../tasks/task-list/mobile-tasks-options'
import { botHomeWorktreeId } from '../core/host-bots-read'
import type { SendTaskTarget } from './send-task-target'
import { SendTaskToBotSheet } from './SendTaskToBotSheet'
import { canCreateWorkspaceFromProjectRow } from '../../tasks/item-detail/mobile-tasks-item-mapping'
import { useTaskBotHosts } from './use-task-bot-hosts'
export type SendTaskToBot = ReturnType<typeof useSendTaskToBot>
export function useSendTaskToBot(
  model: ConnectionPresentationModel,
  projectRow: Pick<ProjectRowOwner, 'closeProjectRow' | 'projectRowItem'>
) {
  const { hostId, router } = model
  const { closeProjectRow, projectRowItem } = projectRow
  const opened = useRef(0)
  const [target, setTarget] = useState<(SendTaskTarget & { key: number }) | null>(null)
  const [busy, updateBusy] = useState(false)
  const [hasNote, setHasNote] = useState(false)
  const hostLabel = useHostDisplay(useHostProfile(hostId)).title
  const eligible = projectRowItem !== null && canCreateWorkspaceFromProjectRow(projectRowItem)
  const presentHosts = target !== null
  const active = presentHosts || model.actionItem !== null || eligible
  const { heading, hostKeys, offered } = useTaskBotHosts(model, { hostLabel, active, presentHosts })
  const routeShown = useRouteShown()
  const canNavigate = useRef(false)
  const invalidate = useCallback(() => void (canNavigate.current = false), [])
  const nav = useNavigation()
  const watchBlur = useCallback(() => nav.addListener('blur', invalidate), [nav, invalidate])
  useLayoutEffect(watchBlur, [watchBlur])
  useLayoutEffect(() => invalidate, [invalidate, routeShown])
  const setBusy = useCallback((sending: boolean) => {
    canNavigate.current ||= sending
    updateBusy(sending)
  }, [])
  const openChat = useCallback<ComponentProps<typeof SendTaskToBotSheet>['onSent']>(
    (host, bot, sessionId) => {
      setTarget(null)
      if (routeShown && canNavigate.current && nav.isFocused()) {
        closeProjectRow()
        const route = mobileSessionRouteTarget({
          hostId,
          worktreeId: botHomeWorktreeId(bot),
          name: bot.name,
          paneKey: chatPaneKey(sessionId),
          ...(host.hostId === LOCAL_EXECUTION_HOST_ID ? {} : { executionHost: host.hostId })
        })
        router.push(hostStackRouteHref(route))
      }
    },
    [hostId, nav, routeShown, router, closeProjectRow]
  )
  const onClose = useCallback(() => setTarget(null), [])
  const sheet = { heading, hostKeys, busy, setBusy, setHasNote, onSent: openChat, onClose }
  return {
    offered,
    open: (next: SendTaskTarget) => {
      opened.current += 1
      setTarget({ ...next, key: opened.current })
    },
    drawer: (
      <KeyedBottomDrawer
        sheet={target}
        sheetKey={() => 'send-to-bot'}
        onClose={sheet.onClose}
        dismissible={!busy && !hasNote}
        zIndex={TASK_SECONDARY_DRAWER_Z_INDEX}
      >
        {(presented) => <SendTaskToBotSheet key={presented.key} target={presented} {...sheet} />}
      </KeyedBottomDrawer>
    )
  }
}

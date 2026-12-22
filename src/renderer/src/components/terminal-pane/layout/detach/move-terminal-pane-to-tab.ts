import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { WindowRefusalCode } from '@/runtime/workspace-layout/commands/layout-apply-send'
import { sendLayoutCommandToOwner } from '@/runtime/workspace-layout/commands/layout-owner-command'
import { expectPaneToMountFocused } from '@/runtime/workspace-layout/intents/layout-owner-pane-intents'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'
import type { PaneSide } from '../../../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { createPaneTabPreview } from './terminal-pane-tab-preview'
import {
  holdPaneTabMove,
  reportUnconfirmedPaneMove,
  waitForMovedPane
} from './pending-pane-tab-move'

/** Main changes both trees in one write. Never fall back to creating or closing a tab on refusal. */
export function moveTerminalPaneToTab(args: {
  source: Tab
  target: Tab
  leafId: string
  ptyId: string
  targetLeafId: string
  side: PaneSide
  preview: ReturnType<typeof createPaneTabPreview>
}): void {
  const { source, target, leafId, ptyId, targetLeafId, side } = args
  const { worktreeId } = source
  const release = holdPaneTabMove(
    useAppStore.getState(),
    worktreeId,
    source.entityId,
    leafId,
    ptyId
  )
  if (!release) {
    args.preview.restore()
    return
  }
  const forget = expectPaneToMountFocused(target.entityId, leafId)
  args.preview.commit(target, forget)
  const accept = (routed: boolean) => {
    const state = useAppStore.getState()
    const layout = state.terminalLayoutsByTabId[target.entityId]
    const attached = layout?.ptyIdsByLeafId?.[leafId] === ptyId
    release(attached ? undefined : 'unconfirmed')
    if (!args.preview.confirm()) {
      forget()
      return
    }
    if (
      state.activeWorktreeId === worktreeId &&
      state.activeTabId === target.entityId &&
      attached
    ) {
      if (layout.activeLeafId !== leafId) {
        appStoreActions.setTabLayout(target.entityId, { ...layout, activeLeafId: leafId })
      }
      appStoreActions.activateTab(target.id, { worktreeId, recordFocus: true })
    } else if (!routed) {
      forget()
    }
  }
  const refused = (code?: WindowRefusalCode) => {
    if (code === 'call_failed') {
      void waitForMovedPane({
        worktreeId,
        sourceTabId: source.entityId,
        targetTabId: target.entityId,
        leafId,
        ptyId
      }).then((pane) => {
        if (pane) {
          accept(true)
          return
        }
        release('unconfirmed')
        forget()
        args.preview.restore()
        reportUnconfirmedPaneMove()
      })
      return
    }
    release()
    forget()
    args.preview.restore()
    toast.error(translate('terminal.paneMove.toTabFailed', "Couldn't move the pane into this tab."))
  }
  const sent = sendLayoutCommandToOwner(
    worktreeId,
    {
      type: 'movePaneToTab',
      tabId: source.id,
      leafId,
      expectedPtyId: ptyId,
      targetTabId: target.id,
      targetLeafId,
      side
    },
    {
      refused,
      asToday: refused,
      apply: (_, origin) => accept(origin.routed)
    }
  )
  if (!sent) {
    refused()
  }
}

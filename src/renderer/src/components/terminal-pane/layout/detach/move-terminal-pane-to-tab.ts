import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { WindowRefusalCode } from '@/runtime/workspace-layout/commands/layout-apply-send'
import { sendLayoutCommandToOwner } from '@/runtime/workspace-layout/commands/layout-owner-command'
import { expectPaneToMountFocused } from '@/runtime/workspace-layout/intents/layout-owner-pane-intents'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'
import type { PaneSide } from '../../../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import { holdPaneTabMove } from './terminal-pane-tab-detach'

/** Main changes both trees in one write. Never fall back to creating or closing a tab on refusal. */
export function moveTerminalPaneToTab(args: {
  source: Tab
  target: Tab
  leafId: string
  ptyId: string
  targetLeafId: string
  side: PaneSide
  accepted: () => boolean
  refused: () => void
}): void {
  const { source, target, leafId, ptyId, targetLeafId, side } = args
  const { worktreeId } = source
  const release = holdPaneTabMove(useAppStore.getState(), worktreeId, source.entityId, leafId)
  if (!release) {
    args.refused()
    return
  }
  const forget = expectPaneToMountFocused(target.entityId, leafId)
  const accept = (routed: boolean) => {
    release()
    if (!args.accepted()) {
      forget()
      return
    }
    const state = useAppStore.getState()
    const layout = state.terminalLayoutsByTabId[target.entityId]
    if (
      state.activeWorktreeId === worktreeId &&
      state.activeTabId === target.entityId &&
      layout?.ptyIdsByLeafId?.[leafId] === ptyId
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
    // A lost reply cannot undo a move the owner's frame already shows.
    if (
      code === 'call_failed' &&
      useAppStore.getState().terminalLayoutsByTabId[target.entityId]?.ptyIdsByLeafId?.[leafId] ===
        ptyId
    ) {
      accept(true)
      return
    }
    release()
    forget()
    args.refused()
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

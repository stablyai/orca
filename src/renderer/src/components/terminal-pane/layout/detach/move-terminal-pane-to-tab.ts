import { toast } from 'sonner'
import { moveNativeChatPaneDraft } from '@/components/native-chat/drafts/native-chat-composer-draft-move'
import { translate } from '@/i18n/i18n'
import { sendLayoutCommandToOwner } from '@/runtime/workspace-layout/commands/layout-owner-command'
import { expectPaneToMountFocused } from '@/runtime/workspace-layout/intents/layout-owner-pane-intents'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'
import { makePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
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
  refused: () => void
}): void {
  const { source, target, leafId, ptyId, targetLeafId, side } = args
  const { worktreeId } = source
  const release = holdPaneTabMove(leafId)
  if (!release) {
    args.refused()
    return
  }
  const forget = expectPaneToMountFocused(target.entityId, leafId)
  const refused = () => {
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
      apply: (_, origin) => {
        release()
        if (!origin.routed) {
          forget()
        }
        // A paired host can acknowledge the write before its disconnected layout stream catches up.
        const fromPaneKey = makePaneKey(source.entityId, leafId)
        const toPaneKey = makePaneKey(target.entityId, leafId)
        appStoreActions.transferAgentPaneAuthority({ fromPaneKey, toPaneKey, ptyId })
        moveNativeChatPaneDraft(fromPaneKey, toPaneKey)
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
        }
      }
    }
  )
  if (!sent) {
    refused()
  }
}

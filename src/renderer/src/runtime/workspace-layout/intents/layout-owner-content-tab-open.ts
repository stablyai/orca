// Send browser/chat/simulator open with proposed IDs; main’s frame draws tab/content before selection/focus. afterPendingTab waits for that result.

import { sendLayoutApply, type WindowLayoutCommand } from '../commands/layout-apply-send'
import { beginPendingTab } from './layout-owner-pending-tabs'
import { expectTabFacts, type PendingTabFacts } from './layout-owner-pending-tab-facts'

type ContentTabOpenCommand = Extract<
  WindowLayoutCommand,
  { type: 'openBrowserTab' | 'openAgentSessionTab' | 'openSimulatorTab' | 'openRoomTab' }
>

export type ContentTabOpen = {
  worktreeId: string
  /** What the tab shows: a browser record, chat session, bot group or the simulator tab itself. */
  entityId: string
  command: ContentTabOpenCommand
  facts: Omit<PendingTabFacts, 'worktreeId' | 'tabId'>
  /** Runs once main's frame drew the tab, with the id it shows. */
  shown: (tabId: string) => void
  /** Today's draw, for a twin main may route to a paired server; the tab id it drew, if any. */
  drawHere: () => string | null
}

/** False when main is not asked (a paired server owns the workspace's layout); draw as today. */
export function openContentTabThroughLayoutOwner(
  state: Parameters<typeof sendLayoutApply>[0],
  open: ContentTabOpen
): boolean {
  const { worktreeId, command } = open
  const groupId = command.groupId
  const settle = beginPendingTab(command.tabId, worktreeId, open.entityId, {
    kind: 'open',
    groupId
  })
  const release = expectTabFacts({ ...open.facts, worktreeId, tabId: command.tabId })
  const sent = sendLayoutApply(state, worktreeId, command, {
    apply: (result) => {
      const shownId = result.tabId ?? command.tabId
      // The frame drew the tab with these facts; the store holds them from here on.
      release()
      try {
        open.shown(shownId)
      } finally {
        settle(shownId)
      }
    },
    asToday: () => {
      release()
      settle(open.drawHere())
    },
    // A failed call may hide an open main applied; only main's own refusal says no tab comes.
    refused: (code) => {
      release()
      settle(null, code === 'call_failed')
    }
  })
  if (!sent) {
    release()
    settle(null)
  }
  return sent
}
